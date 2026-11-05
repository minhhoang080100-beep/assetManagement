import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  APPLICATION_DATABASE_AUDIT_CONFIRMATION,
  AUDIT_COLLECTIONS,
  EXPECTED_UNIQUE_INDEXES,
  analyzeDataAudit,
  formatHumanAuditReport,
  formatSafeAuditFailure,
  resolveAuditMongoUri,
} from './dataAudit.js';

const expectedIndexes = () => {
  const indexes = {};
  for (const expected of EXPECTED_UNIQUE_INDEXES) {
    indexes[expected.collection] ||= [];
    indexes[expected.collection].push({
      name: expected.name || `${Object.keys(expected.key).join('_')}_test`,
      key: expected.key,
      unique: expected.unique,
      sparse: expected.sparse,
      partialFilterExpression: expected.partialFilterExpression,
    });
  }
  return indexes;
};

function healthySnapshot() {
  return {
    databaseName: 'asset-management',
    topologyType: 'ReplicaSetWithPrimary',
    consistentSnapshot: true,
    collectionsPresent: Object.values(AUDIT_COLLECTIONS),
    indexes: expectedIndexes(),
    indexReadErrors: [],
    users: [
      { _id: 'u1', username: 'system_admin', role: 'ADMIN', department: 'CNTT', isActive: true },
      { _id: 'u2', username: 'hcth_operator', role: 'HCTH', department: 'Phòng Hành chính tổng hợp', isActive: true },
      {
        _id: 'u3', username: 'deputy', role: 'DEPUTY_DIRECTOR', department: 'Ban TGĐ', isActive: true,
        approvalDelegation: {
          isActive: true,
          reference: '01/UQ',
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validUntil: new Date('2026-12-31T23:59:59.999Z'),
          scopes: ['PROCUREMENT', 'REPAIR'],
        },
      },
    ],
    equipment: [{
      _id: 'e1', code: 'TS-001', name: 'Máy tính', department: 'Phòng A', status: 'Tốt',
      procurementSource: { requestId: 'p1', itemId: 'i1', unitIndex: 0 },
    }],
    repairs: [{ _id: 'r1', reqCode: 'SC-001', equipmentId: 'e1', equipmentCode: 'TS-001', department: 'Phòng A', status: 'Đã hoàn thành' }],
    maintenancePlans: [{
      _id: 'm1', status: 'Đã thực hiện', department: 'Phòng A',
      items: [{ _id: 'mi1', equipmentId: 'e1', equipmentCode: 'TS-001', department: 'Phòng A', status: 'Đã thực hiện' }],
    }],
    disposals: [{ _id: 'd1', equipmentId: 'e1', equipmentCode: 'TS-001', equipmentName: 'Máy tính', department: 'Phòng A', status: 'Từ chối' }],
    rejectedProcurements: [],
    procurementNotices: [{ _id: 'n1', targetYear: 2026 }],
  };
}

test('healthy snapshot has no blocker or warning checks', () => {
  const report = analyzeDataAudit(healthySnapshot(), {
    now: new Date('2026-06-01T00:00:00.000Z'),
  });
  assert.equal(report.meta.mode, 'READ_ONLY_DRY_RUN');
  assert.equal(report.summary.blockers, 0);
  assert.equal(report.summary.warnings, 0);
  assert.ok(report.summary.passed > 0);
});

test('unsafe legacy snapshot reports role, link, disposal, index and topology blockers', () => {
  const snapshot = healthySnapshot();
  snapshot.topologyType = 'Standalone';
  snapshot.consistentSnapshot = false;
  snapshot.indexes = {};
  snapshot.users = [
    { _id: 'u1', username: 'Admin_HCTH', role: 'ADMIN', department: 'Phòng Hành chính tổng hợp', isActive: true },
    { _id: 'u2', username: ' admin_hcth ', role: 'ADMIN', department: 'Phòng Hành chính tổng hợp', isActive: true },
    {
      _id: 'u3', username: 'deputy', role: 'DEPUTY_DIRECTOR', department: 'Ban TGĐ', isActive: true,
      approvalDelegation: { isActive: true, reference: '', scopes: ['UNKNOWN'] },
    },
  ];
  snapshot.equipment = [{ _id: 'e1', code: 'TS-001', name: 'Máy tính', department: 'Phòng A', status: 'Tốt' }];
  snapshot.repairs = [{ _id: 'r1', reqCode: 'SC-001', equipmentCode: 'MISSING', department: 'Phòng A', status: 'Đang sửa chữa' }];
  snapshot.maintenancePlans = [{
    _id: 'm1', status: 'TGĐ phê duyệt', department: 'Phòng A',
    items: [{ _id: 'mi1', equipmentCode: 'MISSING', status: 'Chưa thực hiện' }],
  }];
  snapshot.disposals = [
    { _id: 'd1', equipmentCode: 'TS-001', equipmentName: 'Sai tên', department: 'Phòng A', status: 'Chờ duyệt' },
    { _id: 'd2', equipmentCode: 'TS-001', equipmentName: 'Máy tính', department: 'Phòng A', status: 'TGĐ phê duyệt' },
  ];
  snapshot.rejectedProcurements = [{ _id: 'p1', title: 'Mua máy', department: 'Phòng A', status: 'Từ chối' }];

  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const failedIds = new Set(report.checks.filter((check) => check.status === 'FAIL').map((check) => check.id));
  assert.ok(report.summary.blockers > 0);
  for (const id of [
    'ACTIVE_HCTH',
    'DUPLICATE_NORMALIZED_USERNAME',
    'INVALID_ACTIVE_DEPUTY_DELEGATION',
    'REPAIR_EQUIPMENT_LINK_BLOCKER',
    'MAINTENANCE_EQUIPMENT_LINK_BLOCKER',
    'ACTIVE_DISPOSAL_DATA_BLOCKER',
    'DUPLICATE_ACTIVE_DISPOSAL',
    'REJECTED_PROCUREMENT_MISSING_REASON',
    'MISSING_REQUIRED_UNIQUE_INDEX',
    'CONSISTENT_READ_SNAPSHOT',
    'TRANSACTION_CAPABLE_TOPOLOGY',
  ]) assert.ok(failedIds.has(id), `expected failed check ${id}`);
});

test('active disposal rejects an unknown activeEquipmentId even when equipmentId is missing', () => {
  const snapshot = healthySnapshot();
  snapshot.disposals = [{
    _id: 'd1',
    activeEquipmentId: 'missing-equipment',
    equipmentCode: 'TS-001',
    equipmentName: 'Máy tính',
    department: 'Phòng A',
    status: 'Chờ duyệt',
  }];

  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const check = report.checks.find((item) => item.id === 'ACTIVE_DISPOSAL_DATA_BLOCKER');
  assert.equal(check.status, 'FAIL');
  assert.equal(check.severity, 'BLOCKER');
  assert.match(check.samples[0].reason, /activeEquipmentId/);
});

test('active disposals without an equipment code are not treated as duplicates by an empty key', () => {
  const snapshot = healthySnapshot();
  snapshot.disposals = [
    { _id: 'd1', activeEquipmentId: 'missing-1', department: 'Phòng A', status: 'Chờ duyệt' },
    { _id: 'd2', activeEquipmentId: 'missing-2', department: 'Phòng B', status: 'TGĐ phê duyệt' },
  ];

  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const dataCheck = report.checks.find((item) => item.id === 'ACTIVE_DISPOSAL_DATA_BLOCKER');
  const duplicateCheck = report.checks.find((item) => item.id === 'DUPLICATE_ACTIVE_DISPOSAL');
  assert.equal(dataCheck.status, 'FAIL');
  assert.equal(duplicateCheck.status, 'PASS');
});

test('archived repair is not treated as active only because its status is active', () => {
  const snapshot = healthySnapshot();
  snapshot.equipment[0].status = 'Thanh lý';
  snapshot.equipment[0].archivedAt = new Date('2026-05-01T00:00:00.000Z');
  snapshot.repairs = [{
    _id: 'r1',
    reqCode: 'SC-001',
    equipmentId: 'e1',
    equipmentCode: 'TS-001',
    department: 'Phòng A',
    status: 'Chờ duyệt',
    archivedAt: new Date('2026-05-02T00:00:00.000Z'),
  }];

  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const check = report.checks.find((item) => item.id === 'REPAIR_EQUIPMENT_LINK_BLOCKER');
  assert.equal(check.status, 'PASS');
});

test('audit blocks conclusions when collection reads do not share a consistent snapshot', () => {
  const snapshot = healthySnapshot();
  snapshot.consistentSnapshot = false;
  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const check = report.checks.find((item) => item.id === 'CONSISTENT_READ_SNAPSHOT');
  assert.equal(check.status, 'FAIL');
  assert.equal(check.severity, 'BLOCKER');
  assert.equal(report.meta.consistentSnapshot, false);
});

test('replica set without a primary is not reported as currently transaction-capable', () => {
  const snapshot = healthySnapshot();
  snapshot.topologyType = 'ReplicaSetNoPrimary';
  snapshot.consistentSnapshot = false;
  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const check = report.checks.find((item) => item.id === 'TRANSACTION_CAPABLE_TOPOLOGY');
  assert.equal(check.status, 'FAIL');
  assert.equal(report.meta.transactionsSupported, false);
});

test('application database audit needs an explicit read-only marker', () => {
  assert.throws(() => resolveAuditMongoUri({ MONGODB_URI: 'mongodb://localhost/app' }), /AUDIT_MONGODB_URI/);
  assert.equal(
    resolveAuditMongoUri({
      MONGODB_URI: 'mongodb://localhost/app',
      ALLOW_APPLICATION_DATABASE_AUDIT: APPLICATION_DATABASE_AUDIT_CONFIRMATION,
    }),
    'mongodb://localhost/app',
  );
  assert.equal(
    resolveAuditMongoUri({ AUDIT_MONGODB_URI: 'mongodb://localhost/audit' }),
    'mongodb://localhost/audit',
  );
});

test('human report states read-only mode and safe failure hides connection detail', () => {
  const report = analyzeDataAudit(healthySnapshot(), { now: new Date('2026-06-01T00:00:00.000Z') });
  const text = formatHumanAuditReport(report);
  assert.match(text, /READ ONLY/);
  assert.match(text, /không thay đổi dữ liệu/);

  const failure = formatSafeAuditFailure({
    name: 'MongoServerError',
    code: 18,
    message: 'mongodb+srv://real-user:real-password@private.example/asset',
  });
  assert.doesNotMatch(failure, /real-user|real-password|private\.example/);
  assert.match(failure, /code 18/);
});

test('unsupported CLI arguments never echo a URI or credentials', () => {
  const cliPath = fileURLToPath(new URL('../audit-data.js', import.meta.url));
  const backendPath = fileURLToPath(new URL('..', import.meta.url));
  const secretUri = 'mongodb+srv://leak-user:leak-pass@private.example/app';
  const result = spawnSync(process.execPath, [cliPath, `--uri=${secretUri}`], {
    cwd: backendPath,
    env: {
      ...process.env,
      AUDIT_MONGODB_URI: '',
      MONGODB_URI: '',
      ALLOW_APPLICATION_DATABASE_AUDIT: '',
    },
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  assert.equal(result.status, 1);
  assert.doesNotMatch(output, /leak-user|leak-pass|private\.example|mongodb\+srv/);
});

test('audit runner contains only read operations and does not initialize models', () => {
  const source = readFileSync(new URL('../audit-data.js', import.meta.url), 'utf8');
  assert.match(source, /withTransaction\s*\(/);
  assert.match(source, /readConcern:\s*\{\s*level:\s*'snapshot'\s*\}/);
  assert.doesNotMatch(source, /Promise\.all\s*\(/);
  assert.doesNotMatch(
    source,
    /\.(?:insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|replaceOne|bulkWrite|drop|createIndex|createCollection|syncIndexes)\s*\(/,
  );
  assert.doesNotMatch(source, /\$(?:out|merge)\b/);
  assert.doesNotMatch(source, /models\//);
  assert.doesNotMatch(source, /mongoose\.model\s*\(/);
});
