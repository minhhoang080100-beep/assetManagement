import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  bulkEquipmentSchema,
  createDisposalRequestSchema,
  createEquipmentSchema,
  createInventoryAuditSchema,
  updateEquipmentSchema,
} from './schemas.js';
import { completeInventoryAuditSchema, inventoryExtraSchema, updateInventoryItemResultSchema } from './inventorySchemas.js';
import { hasVerifiedObservation, inventoryBookValues, inventoryReconciliationNote, inventoryRevisionFilter } from './inventoryResults.js';
import { inventoryCreationIdentity } from './inventoryCreation.js';

const inventoryBase = {
  title: 'Kiểm kê năm 2026',
  period: '2026',
  items: [{
    equipmentCode: 'TS-001',
    equipmentName: 'Máy tính',
    department: 'HCTH',
    actualStatus: 'Kém phẩm chất',
    recommendation: 'Thanh lý',
  }],
};

test('inventory creation identity separates selected assets, whole counts and explicit recounts', () => {
  const identity = (period, codes, previous) => inventoryCreationIdentity('Kho A', period, codes, previous);
  const base = identity('Cuối  NĂM');
  assert.match(base.id, /^[0-9a-f]{24}$/);
  assert.equal(identity('  cuối năm ').digest, base.digest);
  assert.notEqual(identity('Cuối năm', ['A']).digest, base.digest);
  assert.equal(identity('Cuối năm', ['B', 'A']).digest, identity('Cuối năm', ['A', 'B']).digest);
  assert.notEqual(identity('Cuối năm', undefined, base.id).digest, base.digest);
  assert.notEqual(inventoryCreationIdentity('Kho B', 'Cuối năm').digest, base.digest);
});

test('inventory may recommend disposal but cannot directly set Thanh lý', () => {
  assert.equal(createInventoryAuditSchema.safeParse(inventoryBase).success, true);
  const invalid = structuredClone(inventoryBase);
  invalid.items[0].actualStatus = 'Thanh lý';
  assert.equal(createInventoryAuditSchema.safeParse(invalid).success, false);
});

test('day-to-day equipment APIs reject workflow-owned states', () => {
  const base = { name: 'Máy tính', department: 'HCTH' };
  assert.equal(createEquipmentSchema.safeParse({ ...base, status: 'Tốt' }).success, true);
  assert.equal(createEquipmentSchema.safeParse({ ...base, status: 'Đang sửa chữa' }).success, false);
  assert.equal(updateEquipmentSchema.safeParse({ status: 'Thanh lý' }).success, false);
  assert.equal(bulkEquipmentSchema.safeParse([{ ...base, code: 'TS-001', status: 'Thanh lý' }]).success, false);
});

test('direct equipment maintenance endpoint is retired in favor of the approved workflow', () => {
  const routeSource = readFileSync(new URL('../routes/equipmentRoutes.js', import.meta.url), 'utf8');
  const retiredRoute = routeSource.slice(routeSource.indexOf("router.post('/:code/maintenance'"));
  assert.match(retiredRoute, /status\(410\)/);
  assert.doesNotMatch(retiredRoute, /\$push\s*:\s*\{\s*history/);
});

test('disposal intake requires an existing asset identifier and ignores client labels', () => {
  assert.equal(createDisposalRequestSchema.safeParse({ reason: 'Hư hỏng' }).success, false);
  const parsed = createDisposalRequestSchema.parse({
    equipmentId: '507f1f77bcf86cd799439011',
    equipmentName: 'Tên giả từ trình duyệt',
    department: 'Đơn vị giả',
    reason: 'Hư hỏng không thể khắc phục',
  });
  assert.deepEqual(parsed, {
    equipmentId: '507f1f77bcf86cd799439011',
    reason: 'Hư hỏng không thể khắc phục',
  });
});

test('inventory result update requires a revision and blocks direct disposal status', () => {
  const valid = {
    expectedRevision: 0,
    actualStatus: 'Kém phẩm chất',
    condition: 35,
    note: 'Thiết bị xuống cấp',
    recommendation: 'Thanh lý',
  };
  assert.equal(updateInventoryItemResultSchema.safeParse(valid).success, true);
  assert.equal(updateInventoryItemResultSchema.safeParse({ ...valid, expectedRevision: -1 }).success, false);
  assert.equal(updateInventoryItemResultSchema.safeParse({ ...valid, actualStatus: 'Thanh lý' }).success, false);
  assert.equal(completeInventoryAuditSchema.safeParse({ status: 'Hoàn tất', expectedRevision: 2 }).success, true);
  assert.equal(completeInventoryAuditSchema.safeParse({ status: 'Hoàn tất' }).success, false);
});

test('legacy audit revision zero matches missing revision while later revisions require exact CAS', () => {
  assert.deepEqual(inventoryRevisionFilter(0), {
    $or: [{ revision: 0 }, { revision: { $exists: false } }],
  });
  assert.deepEqual(inventoryRevisionFilter(4), { revision: 4 });
  assert.throws(() => inventoryRevisionFilter(-1), /không hợp lệ/i);
});

test('count observations protect changed, missing and workflow-reserved assets', () => {
  const asset = { _id: 'a1', code: 'TS-001', department: 'HCTH', status: 'Tốt', condition: 90, updatedAt: new Date() };
  const item = { ...inventoryBookValues(asset), equipmentCode: asset.code, department: asset.department,
    actualStatus: 'Tốt', condition: 70, recommendation: 'Không', presence: 'found', checkedBy: 'counter', checkedAt: new Date() };
  assert.equal(inventoryReconciliationNote(item, asset), '');
  assert.ok(hasVerifiedObservation(item));
  assert.equal(hasVerifiedObservation({ ...item, condition: null }), false);
  assert.equal(hasVerifiedObservation({ ...item, presence: 'missing' }), false);
  assert.ok(hasVerifiedObservation({ ...item, presence: 'missing', note: 'Chưa tìm thấy tại vị trí cũ' }));
  for (const variant of [null, { ...asset, _id: 'replaced' }, { ...asset, department: 'Mới' },
    { ...asset, condition: 89 }, { ...asset, updatedAt: new Date(0) }, { ...asset, workflowReservation: { workflowId: 'r1' } }]) {
    assert.ok(inventoryReconciliationNote(item, variant));
  }
  assert.ok(inventoryReconciliationNote({ ...item, actualStatus: 'Đang sửa chữa' }, asset));
  assert.ok(inventoryReconciliationNote({ ...item, presence: 'missing' }, asset));
});

test('missing requires a field note and cannot submit catalog edits', () => {
  const body = { presence: 'missing', expectedRevision: 1, actualStatus: 'Tốt', condition: 100, note: 'Kiểm tra lại sổ' };
  assert.deepEqual(updateInventoryItemResultSchema.parse(body), {
    presence: 'missing', expectedRevision: 1, note: body.note,
  });
  assert.equal(updateInventoryItemResultSchema.safeParse({ ...body, note: '  ' }).success, false);
  assert.equal(updateInventoryItemResultSchema.safeParse({ ...body, expectedRevision: null }).success, false);
});

test('observations accept server-derived names for assigned counters and validate explicitly submitted names', () => {
  for (const [schema, fields] of [
    [updateInventoryItemResultSchema, { presence: 'found', actualStatus: 'Tốt', condition: 90, recommendation: 'Không' }],
    [updateInventoryItemResultSchema, { presence: 'missing', note: 'Đã đối chiếu' }],
    [inventoryExtraSchema, { equipmentName: 'Tủ hồ sơ', note: 'Trong kho' }],
  ]) {
    const base = { ...fields, expectedRevision: 0 };
    assert.equal(schema.parse(base).inspectorName, undefined);
    assert.equal(schema.parse({ ...base, inspectorName: ' Nguyễn Thị An ' }).inspectorName, 'Nguyễn Thị An');
    for (const invalid of ['   ', null, 'a'.repeat(201), 'An\nBình']) {
      assert.equal(schema.safeParse({ ...base, inspectorName: invalid }).success, false);
    }
  }
});

test('inventory completion claims one revision and uses an idempotent history source', () => {
  const routeSource = readFileSync(new URL('../routes/inventoryRoutes.js', import.meta.url), 'utf8');
  assert.match(routeSource, /completionToken:\s*\{\s*\$exists:\s*false\s*\}/);
  assert.match(routeSource, /\$inc:\s*\{\s*revision:\s*1\s*\}/);
  assert.match(routeSource, /sourceId\s*=\s*`inventory:\$\{audit\._id\}`/);
  assert.match(routeSource, /'history\.sourceId':\s*\{\s*\$ne:\s*sourceId\s*\}/);
});
