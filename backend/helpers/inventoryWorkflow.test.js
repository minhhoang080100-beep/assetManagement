import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bulkEquipmentSchema,
  createDisposalRequestSchema,
  createEquipmentSchema,
  createInventoryAuditSchema,
  updateEquipmentSchema,
} from './schemas.js';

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
