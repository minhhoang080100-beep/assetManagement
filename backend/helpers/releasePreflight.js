import {
  REQUIRED_RELEASE_COLLECTIONS,
  REQUIRED_RELEASE_INDEXES,
} from './releaseIndexes.js';

const asNonNegativeInteger = (value, field) => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Release preflight nhận ${field} không hợp lệ.`);
  }
  return value;
};

const requireObject = (value, field) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Release preflight thiếu ${field}.`);
  }
  return value;
};

const normalizeFingerprint = (value, field) => {
  const fingerprint = String(value || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) {
    throw new Error(`Release preflight thiếu ${field} hợp lệ.`);
  }
  return fingerprint;
};

export function sanitizeReleaseCliError(value) {
  return String(value || 'Lỗi không xác định')
    .replace(/(mongodb(?:\+srv)?:\/\/)[^@\s]+@/gi, '$1***@')
    .replace(/([?&](?:password|pwd)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/T!1a[A-Za-z0-9_-]+/g, '[REDACTED]')
    .trim();
}

function check(id, passed, count, message) {
  return Object.freeze({
    id,
    status: passed ? 'PASS' : 'FAIL',
    count,
    message,
  });
}

export function buildReleasePreflightReport({
  auditReport,
  accountReport,
  indexReport,
  expectedTargetFingerprint,
  generatedAt = new Date(),
}) {
  const audit = requireObject(auditReport, 'auditReport');
  const accounts = requireObject(accountReport, 'accountReport');
  const indexes = requireObject(indexReport, 'indexReport');
  const auditMeta = requireObject(audit.meta, 'auditReport.meta');
  const auditSummary = requireObject(audit.summary, 'auditReport.summary');

  if (auditMeta.mode !== 'READ_ONLY_DRY_RUN' || accounts.dryRun !== true || indexes.dryRun !== true) {
    throw new Error('Release preflight chỉ chấp nhận kết quả dry-run chỉ đọc.');
  }
  if (auditMeta.databaseName !== 'asset-management') {
    throw new Error('Release preflight chỉ áp dụng cho database asset-management.');
  }

  const expectedFingerprint = normalizeFingerprint(expectedTargetFingerprint, 'expectedTargetFingerprint');
  const accountFingerprint = normalizeFingerprint(accounts.targetFingerprint, 'account targetFingerprint');
  const indexFingerprint = normalizeFingerprint(indexes.targetFingerprint, 'index targetFingerprint');
  if (accountFingerprint !== expectedFingerprint || indexFingerprint !== expectedFingerprint) {
    throw new Error('Fingerprint dry-run không cùng cluster/database; dừng release preflight.');
  }

  const dataBlockers = asNonNegativeInteger(auditSummary.blockers, 'audit blockers');
  const dataWarnings = asNonNegativeInteger(auditSummary.warnings, 'audit warnings');
  const dataPassed = asNonNegativeInteger(auditSummary.passed, 'audit passed');
  const dataReady = dataBlockers === 0
    && dataPassed > 0
    && auditMeta.consistentSnapshot === true
    && auditMeta.transactionsSupported === true;

  const accountCount = asNonNegativeInteger(accounts.accountCount, 'accountCount');
  const invalidPasswordVersionCount = asNonNegativeInteger(
    accounts.invalidPasswordVersionCount,
    'invalidPasswordVersionCount',
  );
  const pendingPasswordChangeCount = asNonNegativeInteger(
    accounts.pendingPasswordChangeCount,
    'pendingPasswordChangeCount',
  );
  const accountReady = accounts.alreadyApplied === true
    && accounts.systemAdminReady === true
    && accounts.hcthReady === true
    && invalidPasswordVersionCount === 0
    && pendingPasswordChangeCount === 0;

  const sourceFingerprint = normalizeFingerprint(accounts.sourceFingerprint, 'account sourceFingerprint');
  const collectionRows = Array.isArray(indexes.collections) ? indexes.collections : [];
  const indexRows = Array.isArray(indexes.indexes) ? indexes.indexes : [];
  const collectionByName = new Map(collectionRows.map((entry) => [String(entry?.name || ''), entry]));
  const indexByName = new Map(indexRows.map((entry) => [
    `${String(entry?.collection || '')}.${String(entry?.name || '')}`,
    entry,
  ]));
  const requiredIndexNames = REQUIRED_RELEASE_INDEXES.map(
    (definition) => `${definition.collection}.${definition.options.name}`,
  );
  const missingCollections = REQUIRED_RELEASE_COLLECTIONS
    .filter((name) => collectionByName.get(name)?.exists !== true);
  const missingIndexes = requiredIndexNames
    .filter((name) => indexByName.get(name)?.exists !== true);
  const duplicateIndexGroups = requiredIndexNames
    .filter((name) => indexByName.has(name))
    .map((name) => ({
      index: name,
      count: asNonNegativeInteger(indexByName.get(name).duplicateCount, 'duplicateCount'),
    }))
    .filter((entry) => entry.count > 0);
  const indexJournalStatus = indexes.journal?.status || 'missing';
  const indexReady = indexJournalStatus === 'completed'
    && missingCollections.length === 0
    && missingIndexes.length === 0
    && duplicateIndexGroups.length === 0;

  const checks = [
    check(
      'DATA_AUDIT_READY',
      dataReady,
      dataBlockers + (auditMeta.consistentSnapshot === true ? 0 : 1)
        + (auditMeta.transactionsSupported === true ? 0 : 1)
        + (dataPassed > 0 ? 0 : 1),
      'Audit dữ liệu phải còn 0 blocker trên snapshot nhất quán và topology có transaction.',
    ),
    check(
      'ACCOUNT_MIGRATION_READY',
      accountReady,
      invalidPasswordVersionCount + pendingPasswordChangeCount
        + (accounts.alreadyApplied === true ? 0 : 1)
        + (accounts.systemAdminReady === true ? 0 : 1)
        + (accounts.hcthReady === true ? 0 : 1),
      'Migration tài khoản phải hoàn tất, ADMIN/HCTH sẵn sàng và không còn user chờ đổi mật khẩu.',
    ),
    check(
      'INDEX_MIGRATION_READY',
      indexReady,
      missingCollections.length + missingIndexes.length
        + duplicateIndexGroups.reduce((sum, entry) => sum + entry.count, 0)
        + (indexJournalStatus === 'completed' ? 0 : 1),
      'Collection/index release và journal migration phải hoàn tất, không có duplicate.',
    ),
  ];

  return Object.freeze({
    meta: Object.freeze({
      mode: 'READ_ONLY_COMPOSITE_PREFLIGHT',
      generatedAt: generatedAt.toISOString(),
      databaseName: auditMeta.databaseName,
      targetFingerprint: expectedFingerprint,
      sourceFingerprint,
      coordinatedSnapshot: false,
    }),
    ready: checks.every((entry) => entry.status === 'PASS'),
    summary: Object.freeze({
      dataBlockers,
      dataWarnings,
      dataPassed,
      accountCount,
      invalidPasswordVersionCount,
      pendingPasswordChangeCount,
      missingCollections,
      missingIndexes,
      duplicateIndexGroups,
      indexJournalStatus,
    }),
    checks,
  });
}

export function formatReleasePreflightReport(report) {
  const lines = [
    'ASSET MANAGEMENT RELEASE PREFLIGHT — READ ONLY',
    `Database: ${report.meta.databaseName}`,
    `Target fingerprint: ${report.meta.targetFingerprint}`,
    `Source fingerprint: ${report.meta.sourceFingerprint || 'N/A'}`,
    `Result: ${report.ready ? 'GO CANDIDATE' : 'NO-GO'}`,
    '',
  ];
  for (const entry of report.checks) {
    lines.push(`[${entry.status}] ${entry.id}; count=${entry.count}`);
    lines.push(`  ${entry.message}`);
  }
  lines.push(
    '',
    'Ba thành phần được đọc tuần tự, không phải một snapshot chung.',
    'Preflight cuối chỉ có giá trị khi writer/index DDL đã đóng băng theo runbook.',
    'Công cụ không thay đổi dữ liệu, collection, index hay tạo manifest.',
  );
  return lines.join('\n');
}

