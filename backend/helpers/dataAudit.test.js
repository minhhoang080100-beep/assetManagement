import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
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
      ...expected.options,
      key: expected.key,
    });
  }
  return indexes;
};

const loginHashes = ['admin', 'hcth', 'deputy', 'director'].map((name) => bcrypt.hashSync(name, 4));

function healthySnapshot() {
  return {
    databaseName: 'asset-management',
    topologyType: 'ReplicaSetWithPrimary',
    consistentSnapshot: true,
    collectionsPresent: Object.values(AUDIT_COLLECTIONS),
    indexes: expectedIndexes(),
    indexReadErrors: [],
    users: [
      {
        _id: 'u1', username: 'system_admin', role: 'ADMIN', department: 'CNTT', isActive: true,
        password: loginHashes[0], passwordVersion: 1, mustChangePassword: false,
      },
      {
        _id: 'u2', username: 'hcth_operator', role: 'HCTH', department: 'Phòng Hành chính tổng hợp', isActive: true,
        password: loginHashes[1], passwordVersion: 1, mustChangePassword: false,
      },
      {
        _id: 'u3', username: 'deputy', role: 'DEPUTY_DIRECTOR', department: 'Ban TGĐ', isActive: true,
        password: loginHashes[2], passwordVersion: 1, mustChangePassword: false,
        approvalDelegation: {
          isActive: true,
          reference: '01/UQ',
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validUntil: new Date('2026-12-31T23:59:59.999Z'),
          scopes: ['PROCUREMENT', 'REPAIR', 'MAINTENANCE', 'DISPOSAL'],
        },
      },
      {
        _id: 'u4', username: 'director', role: 'DIRECTOR', department: 'Ban TGĐ', isActive: true,
        password: loginHashes[3], passwordVersion: 1, mustChangePassword: false,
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
    disposals: [{
      _id: 'd1', equipmentId: 'e1', equipmentCode: 'TS-001', equipmentName: 'Máy tính', department: 'Phòng A', status: 'Từ chối',
      rejectionReason: 'Không đủ căn cứ thanh lý', rejectedBy: 'director', rejectedDate: new Date('2026-05-01T00:00:00.000Z'),
    }],
    rejectedProcurements: [],
    procurementNotices: [{ _id: 'n1', targetYear: 2026 }],
    auditOutboxPendingCount: 0,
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

test('pending transactional audit outbox is a blocker without exposing event details', () => {
  const snapshot = healthySnapshot();
  snapshot.auditOutboxPendingCount = 2;
  const report = analyzeDataAudit(snapshot);
  const check = report.checks.find((item) => item.id === 'PENDING_TRANSACTIONAL_AUDIT_OUTBOX');
  assert.equal(check.status, 'FAIL');
  assert.equal(check.severity, 'BLOCKER');
  assert.deepEqual(check.samples, [{ pendingCount: 2 }]);
});

test('audit accepts previously issued labels on historical documents after renumbering', () => {
  const snapshot = healthySnapshot();
  const asset = snapshot.equipment[0];
  asset.legacyCode = asset.code;
  asset.code = 'CNT-TB-CL-KTH-001';
  asset.importedCode = 'KK24-0040-001';
  snapshot.maintenancePlans[0].items[0].equipmentCode = asset.importedCode;
  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  assert.equal(report.summary.blockers, 0);
  assert.equal(report.summary.warnings, 0);
});

test('retirement review lists only unarchived excluded assets without matching disposal evidence', () => {
  const snapshot = healthySnapshot();
  const assets = Array.from({ length: 6 }, (_, i) => ({
    _id: 'eq' + i, code: 'TS-' + i, name: 'Tủ ' + i, department: 'Kho', status: 'Thanh lý',
  }));
  assets[3].history = [{ type: 'Thanh lý' }];
  assets[4].archivedAt = new Date();
  assets[5].status = 'Kém phẩm chất';
  snapshot.equipment = assets;
  snapshot.disposals = [
    { equipmentId: 'eq0', equipmentCode: 'TS-0', department: 'Kho', status: 'Đã thanh lý' },
    { equipmentCode: 'TS-1', department: 'Kho', status: 'Đã thanh lý' },
    { equipmentId: 'eq0', equipmentCode: 'TS-2', status: 'Đã thanh lý' },
    { equipmentId: 'eq2', equipmentCode: 'TS-2', status: 'TGĐ phê duyệt' },
  ];
  const review = analyzeDataAudit(snapshot).checks.find(c => c.id === 'RETIRED_EQUIPMENT_WITHOUT_DISPOSAL_EVIDENCE');
  assert.equal(review.severity, 'WARNING');
  assert.equal(review.count, 1);
  assert.deepEqual(review.samples, [{ equipmentId: 'eq2', code: 'TS-2', name: 'Tủ 2', department: 'Kho' }]);
});

test('active equipment workflows require one matching reservation and reject cross-workflow overlap', () => {
  const snapshot = healthySnapshot();
  snapshot.repairs = [{
    _id: 'r-active', reqCode: 'SC-ACTIVE', equipmentId: 'e1', equipmentCode: 'TS-001',
    department: 'Phòng A', status: 'Đang sửa chữa',
  }];
  snapshot.maintenancePlans = [{
    _id: 'm-active', status: 'Chờ duyệt', department: 'Phòng A',
    items: [{
      _id: 'mi-active', equipmentId: 'e1', equipmentCode: 'TS-001',
      department: 'Phòng A', status: 'Chưa thực hiện', scheduledDate: new Date('2026-07-01T00:00:00.000Z'),
    }],
  }];
  snapshot.equipment[0].workflowReservation = {
    type: 'REPAIR', workflowId: 'r-active', reservedAt: new Date('2026-06-01T00:00:00.000Z'),
  };
  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const check = report.checks.find((item) => item.id === 'EQUIPMENT_WORKFLOW_RESERVATION_BLOCKER');
  assert.equal(check.status, 'FAIL');
  assert.equal(check.severity, 'BLOCKER');
  assert.match(check.samples[0].reason, /2 workflow active/);
  snapshot.maintenancePlans[0].items[0].status = 'Đã chuyển sửa chữa';
  const afterHandoff = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  assert.equal(afterHandoff.checks.find((item) => item.id === check.id).status, 'PASS');
});

test('repairing equipment status and repairing request require each other and an exact reservation', () => {
  const snapshot = healthySnapshot();
  snapshot.equipment[0].status = 'Đang sửa chữa';

  let report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  let check = report.checks.find((item) => item.id === 'EQUIPMENT_REPAIR_STATUS_MISMATCH');
  assert.equal(check.status, 'FAIL');
  assert.match(check.samples[0].reason, /có 0 phiếu/);

  snapshot.repairs = [{
    _id: 'r-active', reqCode: 'SC-ACTIVE', equipmentId: 'e1', equipmentCode: 'TS-001',
    department: 'Phòng A', status: 'Đang sửa chữa',
  }];
  report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  check = report.checks.find((item) => item.id === 'EQUIPMENT_REPAIR_STATUS_MISMATCH');
  assert.equal(check.status, 'FAIL');
  assert.match(check.samples[0].reason, /reservation REPAIR/);

  snapshot.equipment[0].workflowReservation = {
    type: 'REPAIR', workflowId: 'r-active', reservedAt: new Date('2026-06-01T00:00:00.000Z'),
  };
  report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  check = report.checks.find((item) => item.id === 'EQUIPMENT_REPAIR_STATUS_MISMATCH');
  assert.equal(check.status, 'PASS');

  snapshot.equipment[0].status = 'Tốt';
  report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  check = report.checks.find((item) => item.id === 'EQUIPMENT_REPAIR_STATUS_MISMATCH');
  assert.equal(check.status, 'FAIL');
  assert.match(check.samples[0].reason, /tài sản không ở trạng thái/);
});

test('active legacy workflows with normalized code candidates remain blockers until explicitly linked', () => {
  const snapshot = healthySnapshot();
  snapshot.repairs = [{
    _id: 'r-legacy', reqCode: 'SC-LEGACY', equipmentCode: '  ts-001  ',
    department: 'Phòng A', status: 'Chờ duyệt',
  }];
  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const check = report.checks.find((item) => item.id === 'REPAIR_EQUIPMENT_LINK_BLOCKER');
  assert.equal(check.status, 'FAIL');
  assert.equal(check.severity, 'BLOCKER');
  assert.equal(check.samples[0].recordId, 'r-legacy');
});

test('active disposal keyed only by activeEquipmentId still requires canonical link and reservation', () => {
  const snapshot = healthySnapshot();
  snapshot.disposals = [{
    _id: 'd-legacy', activeEquipmentId: 'e1', equipmentCode: ' ts-001 ',
    equipmentName: 'Máy tính', department: 'Phòng A', status: 'Chờ duyệt',
  }];
  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const disposalCheck = report.checks.find((item) => item.id === 'ACTIVE_DISPOSAL_DATA_BLOCKER');
  const reservationCheck = report.checks.find((item) => item.id === 'EQUIPMENT_WORKFLOW_RESERVATION_BLOCKER');
  assert.equal(disposalCheck.status, 'FAIL');
  assert.equal(reservationCheck.status, 'FAIL');
  assert.match(reservationCheck.samples[0].reason, /chưa có reservation/);
});

test('completed disposal requires a canonical liquidated asset and terminal records release active lock', () => {
  const snapshot = healthySnapshot();
  snapshot.equipment[0].status = 'Thanh lý';
  snapshot.disposals = [{
    _id: 'd-completed', equipmentId: 'e1', equipmentCode: 'TS-001',
    equipmentName: 'Máy tính', department: 'Phòng A', status: 'Đã thanh lý',
  }];

  let report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  let check = report.checks.find((item) => item.id === 'TERMINAL_DISPOSAL_DATA_BLOCKER');
  assert.equal(check.status, 'PASS');

  snapshot.equipment[0].status = 'Tốt';
  report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  check = report.checks.find((item) => item.id === 'TERMINAL_DISPOSAL_DATA_BLOCKER');
  assert.equal(check.status, 'FAIL');
  assert.match(check.samples[0].reason, /tài sản đang ở trạng thái Tốt/);

  snapshot.equipment[0].status = 'Thanh lý';
  snapshot.disposals[0].equipmentId = 'missing-equipment';
  report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  check = report.checks.find((item) => item.id === 'TERMINAL_DISPOSAL_DATA_BLOCKER');
  assert.equal(check.status, 'FAIL');
  assert.match(check.samples[0].reason, /equipmentId không tồn tại/);

  snapshot.disposals = [{
    _id: 'd-rejected', equipmentId: 'e1', activeEquipmentId: 'e1', equipmentCode: 'TS-001',
    equipmentName: 'Máy tính', department: 'Phòng A', status: 'Từ chối',
    rejectionReason: 'Không đủ căn cứ', rejectedBy: 'director', rejectedDate: new Date('2026-05-01T00:00:00.000Z'),
  }];
  report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  check = report.checks.find((item) => item.id === 'TERMINAL_DISPOSAL_DATA_BLOCKER');
  assert.equal(check.status, 'FAIL');
  assert.match(check.samples[0].reason, /activeEquipmentId/);
});

test('unsafe legacy snapshot reports role, link, disposal, index and topology blockers', () => {
  const snapshot = healthySnapshot();
  snapshot.topologyType = 'Standalone';
  snapshot.consistentSnapshot = false;
  snapshot.indexes = {};
  snapshot.users = [
    {
      _id: 'u1', username: 'Admin_HCTH', role: 'ADMIN', department: 'Phòng Hành chính tổng hợp', isActive: true,
      password: 'shared-password-hash', mustChangePassword: true,
    },
    {
      _id: 'u2', username: ' admin_hcth ', role: 'ADMIN', department: 'Phòng Hành chính tổng hợp', isActive: true,
      password: 'shared-password-hash', passwordVersion: -1, mustChangePassword: true,
    },
    {
      _id: 'u3', username: 'deputy', role: 'DEPUTY_DIRECTOR', department: 'Ban TGĐ', isActive: true,
      password: 'deputy-password-hash', passwordVersion: 1, mustChangePassword: false,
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
    'ACTIVE_PROCUREMENT_APPROVER',
    'DUPLICATE_NORMALIZED_USERNAME',
    'DUPLICATE_ACTIVE_PASSWORD_HASH',
    'INVALID_PASSWORD_VERSION',
    'ACTIVE_USER_PASSWORD_ROTATION_PENDING',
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

test('rejected repair and disposal records require reasons and trace fields', () => {
  const snapshot = healthySnapshot();
  snapshot.repairs.push({
    _id: 'r2', reqCode: 'SC-002', equipmentId: 'e1', equipmentCode: 'TS-001',
    department: 'Phòng A', status: 'Từ chối',
  });
  snapshot.disposals = [{
    _id: 'd2', equipmentId: 'e1', equipmentCode: 'TS-001', equipmentName: 'Máy tính',
    department: 'Phòng A', status: 'Từ chối',
  }];

  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const failedIds = new Set(report.checks.filter((check) => check.status === 'FAIL').map((check) => check.id));

  for (const id of [
    'REJECTED_REPAIR_MISSING_REASON',
    'REJECTED_REPAIR_MISSING_TRACE',
    'REJECTED_DISPOSAL_MISSING_REASON',
    'REJECTED_DISPOSAL_MISSING_TRACE',
  ]) {
    assert.ok(failedIds.has(id), `${id} should fail for incomplete rejection trace`);
  }
});

test('contract audit requires documents after commercial submission and signoff for executed contracts', () => {
  const snapshot = healthySnapshot();
  const reviewed = {
    status: 'Đã lập kế hoạch', estimatedCost: 20_000_000, requiresContract: false,
    contractNumber: 'HD-TEST', contractAttachment: '/uploads/contract-test.pdf',
  };
  snapshot.procurements = [
    { ...reviewed, _id: 'planned', contractNumber: '' },
    { ...reviewed, _id: 'approved', status: 'TGĐ phê duyệt', contractAttachment: '   ' },
    { ...reviewed, _id: 'submitted', status: 'TGĐ phê duyệt', commercialSubmittedAt: new Date(), contractAttachment: '   ' },
    { ...reviewed, _id: 'implementing', status: 'Đang thực hiện', contractNumber: null },
    { ...reviewed, _id: 'completed', status: 'Hoàn tất', contractNumber: null },
    { ...reviewed, _id: 'imported', status: 'Đã nhập kho', estimatedCost: 30_000_000, contractNumber: null },
    { ...reviewed, _id: 'high-winning-offer', status: 'Đang thực hiện', estimatedCost: 15_000_000, selectedSupplier: 'A',
      quotations: [{ supplier: 'a', price: 20_000_000 }], contractNumber: null },
    { ...reviewed, _id: 'other-expensive-offer', status: 'Đang thực hiện', estimatedCost: 15_000_000, selectedSupplier: 'B',
      quotations: [{ supplier: 'A', price: 20_000_000 }, { supplier: 'B', price: 19_999_999 }], contractNumber: null },
    { ...reviewed, _id: 'valid' },
    { ...reviewed, _id: 'below', estimatedCost: 19_999_999, contractAttachment: null },
    { ...reviewed, _id: 'archived', archivedAt: new Date(), contractAttachment: null },
    { ...reviewed, _id: 'new', status: 'Chờ duyệt', contractAttachment: null },
    { ...reviewed, _id: 'rejected', status: 'Từ chối', contractAttachment: null },
  ];
  const report = analyzeDataAudit(snapshot);
  const check = report.checks.find((row) => row.id === 'REVIEWED_PROCUREMENT_MISSING_CONTRACT');
  assert.equal(check.severity, 'BLOCKER');
  assert.deepEqual(check.samples.map((row) => row.procurementId), [
    'submitted', 'implementing', 'completed', 'imported', 'high-winning-offer',
  ]);
  assert.equal(report.checks.find((row) => row.id === 'EXECUTED_PROCUREMENT_MISSING_CONTRACT_APPROVAL').count, 4);
  assert.doesNotMatch(JSON.stringify(report), /HD-TEST|contract-test\.pdf/);
  assert.equal(report.checks.find((row) => row.id === 'REJECTED_PROCUREMENT_MISSING_REASON').count, 1);
});

test('workflow approver audit requires current coverage for every approval scope', () => {
  const snapshot = healthySnapshot();
  const director = snapshot.users.pop();
  const now = new Date('2026-06-01T00:00:00.000Z');

  let report = analyzeDataAudit(snapshot, { now });
  assert.equal(report.checks.find((item) => item.id === 'ACTIVE_PROCUREMENT_CONTRACT_DIRECTOR').status, 'FAIL');
  assert.equal(
    report.checks.find((item) => item.id === 'ACTIVE_PROCUREMENT_APPROVER').status,
    'PASS',
  );
  for (const id of ['ACTIVE_REPAIR_APPROVER', 'ACTIVE_MAINTENANCE_APPROVER', 'ACTIVE_DISPOSAL_APPROVER']) {
    assert.equal(report.checks.find((item) => item.id === id).status, 'PASS');
  }

  snapshot.users[2].approvalDelegation.validUntil = new Date('2026-05-31T23:59:59.999Z');
  report = analyzeDataAudit(snapshot, { now });
  assert.equal(
    report.checks.find((item) => item.id === 'ACTIVE_PROCUREMENT_APPROVER').status,
    'FAIL',
  );
  for (const id of ['ACTIVE_REPAIR_APPROVER', 'ACTIVE_MAINTENANCE_APPROVER', 'ACTIVE_DISPOSAL_APPROVER']) {
    assert.equal(report.checks.find((item) => item.id === id).status, 'FAIL');
  }

  snapshot.users.push(director);
  report = analyzeDataAudit(snapshot, { now });
  assert.equal(report.checks.find((item) => item.id === 'ACTIVE_PROCUREMENT_CONTRACT_DIRECTOR').status, 'PASS');
  assert.equal(
    report.checks.find((item) => item.id === 'ACTIVE_PROCUREMENT_APPROVER').status,
    'PASS',
  );
  for (const id of ['ACTIVE_REPAIR_APPROVER', 'ACTIVE_MAINTENANCE_APPROVER', 'ACTIVE_DISPOSAL_APPROVER']) {
    assert.equal(report.checks.find((item) => item.id === id).status, 'PASS');
  }
});

test('password audit blocks duplicate active hashes without exposing hash material', () => {
  const snapshot = healthySnapshot();
  const secretHash = 'SECRET_HASH_MUST_NEVER_APPEAR';
  snapshot.users[0].password = secretHash;
  snapshot.users[1].password = secretHash;

  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const check = report.checks.find((item) => item.id === 'DUPLICATE_ACTIVE_PASSWORD_HASH');
  assert.equal(check.status, 'FAIL');
  assert.equal(check.severity, 'BLOCKER');
  assert.equal(check.count, 1);
  assert.equal(check.samples[0].count, 2);
  assert.match(check.samples[0].username, /system_admin/);
  assert.match(check.samples[0].username, /hcth_operator/);
  assert.deepEqual(Object.keys(check.samples[0]).sort(), ['count', 'reason', 'username']);
  assert.doesNotMatch(JSON.stringify(report), /SECRET_HASH_MUST_NEVER_APPEAR/);
  assert.doesNotMatch(formatHumanAuditReport(report), /SECRET_HASH_MUST_NEVER_APPEAR/);
});

test('audit flags unusable active logins and never includes the credential value', () => {
  const snapshot = healthySnapshot();
  snapshot.users[0].username = ' System_Admin ';
  delete snapshot.users[1].password;
  snapshot.users[2].password = 'MALFORMED_CREDENTIAL';
  snapshot.users.push({ ...snapshot.users[1], _id: 'inactive', username: 'inactive', isActive: false });
  const report = analyzeDataAudit(snapshot);
  const check = report.checks.find((item) => item.id === 'INVALID_ACTIVE_LOGIN_RECORD');
  assert.equal(check.severity, 'BLOCKER');
  assert.deepEqual(check.samples, [{ recordId: 'u1' }, { recordId: 'u2' }, { recordId: 'u3' }]);
  assert.doesNotMatch(JSON.stringify(report), /MALFORMED_CREDENTIAL/);
});

test('audit rejects partial and sparse substitutes for ordinary unique indexes', () => {
  const snapshot = healthySnapshot();
  snapshot.indexes.users[0].partialFilterExpression = { role: 'ADMIN' };
  snapshot.indexes.equipment.find((index) => index.key.code).sparse = true;
  const report = analyzeDataAudit(snapshot);
  const check = report.checks.find((item) => item.id === 'MISSING_REQUIRED_UNIQUE_INDEX');
  assert.equal(check.severity, 'BLOCKER');
  assert.deepEqual(check.samples.map((sample) => sample.index).sort(), ['code_1', 'username_1']);
});

test('password audit blocks invalid versions and unfinished active rotations', () => {
  const snapshot = healthySnapshot();
  delete snapshot.users[0].passwordVersion;
  delete snapshot.users[0].mustChangePassword;
  snapshot.users[1].passwordVersion = -1;
  snapshot.users[2].mustChangePassword = true;
  snapshot.users.push({
    _id: 'u4', username: 'inactive_legacy', role: 'USER', isActive: false,
    password: 'inactive-hash', mustChangePassword: true,
  });

  const report = analyzeDataAudit(snapshot, { now: new Date('2026-06-01T00:00:00.000Z') });
  const versionCheck = report.checks.find((item) => item.id === 'INVALID_PASSWORD_VERSION');
  const rotationCheck = report.checks.find((item) => item.id === 'ACTIVE_USER_PASSWORD_ROTATION_PENDING');

  assert.equal(versionCheck.status, 'FAIL');
  assert.equal(versionCheck.severity, 'BLOCKER');
  assert.equal(versionCheck.count, 3);
  assert.deepEqual(
    versionCheck.samples.map((sample) => sample.username).sort(),
    ['hcth_operator', 'inactive_legacy', 'system_admin'],
  );
  assert.ok(versionCheck.samples.every(
    (sample) => JSON.stringify(Object.keys(sample).sort()) === JSON.stringify(['count', 'reason', 'username']),
  ));

  assert.equal(rotationCheck.status, 'FAIL');
  assert.equal(rotationCheck.severity, 'BLOCKER');
  assert.equal(rotationCheck.count, 2);
  assert.deepEqual(
    rotationCheck.samples.map((sample) => sample.username).sort(),
    ['deputy', 'system_admin'],
  );
  assert.deepEqual(Object.keys(rotationCheck.samples[0]).sort(), ['count', 'reason', 'username']);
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
