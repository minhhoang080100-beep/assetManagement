import assert from 'node:assert/strict';
import test from 'node:test';
import { accountingDestinations, archivedRecordView, custodyReadScope, isAccountingCustodian } from './inventoryCustody.js';
import { FLAT_DEPARTMENTS } from './departments.js';

const central = 'Văn phòng Cảng - Phòng Tài chính kế toán';
const branch = 'Cửa Lò - Phòng Kế toán tổng hợp';
const department = 'Cửa Lò - Phòng Kỹ thuật';

test('accounting destinations are existing departments and match the scope of the whole signed file', () => {
  assert.deepEqual(accountingDestinations({ department, items: [{ department }] }), [central, branch]);
  assert.deepEqual(accountingDestinations({ department, items: [{ department: central }] }), [central]);
  assert.deepEqual(accountingDestinations({ department, items: [{}] }), [central]);
  for (const dept of FLAT_DEPARTMENTS) {
    assert.ok(accountingDestinations({ department: dept }).every(unit => FLAT_DEPARTMENTS.includes(unit)));
  }
});

test('only named accounting units with a normal business role receive scoped archive access', () => {
  const scope = { department: branch, items: { $not: { $elemMatch: { department: { $ne: branch } } } } };
  for (const role of ['USER', 'MANAGER']) {
    const user = { role, department: branch };
    assert.equal(isAccountingCustodian(user), true);
    assert.deepEqual(custodyReadScope(user, scope, 'Hoàn tất'), { $or: [scope, {
      status: 'Hoàn tất', 'custody.accountingDepartment': branch, 'custody.sentAt': { $type: 'date' },
    }] });
    assert.equal(isAccountingCustodian({ role, department: 'Phòng Kế toán tổng hợp' }), false);
  }
  for (const role of ['ADMIN', 'HCTH', 'DIRECTOR', 'DEPUTY_DIRECTOR']) {
    assert.equal(isAccountingCustodian({ role, department: branch }), false);
    assert.deepEqual(custodyReadScope({ role, department: branch }, scope, 'Hoàn tất'), scope);
  }
});

test('display deadlines for old dated files without fabricating retention or handoff for undated files', () => {
  const user = { role: 'HCTH' };
  const legacy = { status: 'Hoàn tất', department };
  const archived = archivedRecordView(legacy, user, legacy.status, 5);
  assert.equal(archived.custody, undefined);
  assert.equal(archived.retentionUntil, undefined);
  assert.deepEqual(archived.accountingDestinations, [central, branch]);
  const dated = archivedRecordView({ ...legacy, completedDate: '2024-11-27T08:00:00Z' }, { role: 'USER' }, legacy.status, 5);
  assert.equal(dated.retentionUntil.toISOString(), '2029-11-27T08:00:00.000Z');
  assert.equal(dated.accountingDestinations, undefined);
  const file = { ...legacy, custody: { accountingDepartment: central, hcthLocation: 'Sổ 1, tủ A' } };
  for (const reader of [{ role: 'DIRECTOR', department: central }, { role: 'ADMIN', department: central }, { role: 'USER', department }, { role: 'MANAGER', department: branch }]) {
    assert.equal(archivedRecordView(file, reader, legacy.status, 5).custody, undefined);
  }
  assert.deepEqual(archivedRecordView(file, { role: 'USER', department: central }, legacy.status, 5).custody, file.custody);
});
