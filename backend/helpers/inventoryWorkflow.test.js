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
import { completeInventoryAuditSchema, updateInventoryItemResultSchema } from './inventorySchemas.js';
import { assertInventoryResultMatchesEquipment, inventoryRevisionFilter } from './inventoryResults.js';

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

test('inventory result validates the canonical asset and workflow-owned repair status', () => {
  const item = { equipmentCode: 'TS-001', department: 'HCTH', actualStatus: 'Tốt' };
  const equipment = { code: 'TS-001', department: 'HCTH', status: 'Tốt' };
  assert.doesNotThrow(() => assertInventoryResultMatchesEquipment(item, equipment));
  assert.throws(
    () => assertInventoryResultMatchesEquipment(item, { ...equipment, department: 'Kế toán' }),
    /thay đổi mã hoặc đơn vị/i,
  );
  assert.throws(
    () => assertInventoryResultMatchesEquipment(item, equipment, 'Đang sửa chữa'),
    /qua phiếu sửa chữa/i,
  );
  assert.throws(
    () => assertInventoryResultMatchesEquipment(item, { ...equipment, status: 'Đang sửa chữa' }, 'Tốt'),
    /còn trong quy trình sửa chữa/i,
  );
});

test('inventory completion claims one revision and uses an idempotent history source', () => {
  const routeSource = readFileSync(new URL('../routes/inventoryRoutes.js', import.meta.url), 'utf8');
  assert.match(routeSource, /completionToken:\s*\{\s*\$exists:\s*false\s*\}/);
  assert.match(routeSource, /\$inc:\s*\{\s*revision:\s*1\s*\}/);
  assert.match(routeSource, /sourceId\s*=\s*`inventory:\$\{audit\._id\}`/);
  assert.match(routeSource, /'history\.sourceId':\s*\{\s*\$ne:\s*sourceId\s*\}/);
});
