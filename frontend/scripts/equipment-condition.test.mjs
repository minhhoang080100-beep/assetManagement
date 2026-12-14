import assert from 'node:assert/strict';
import test from 'node:test';
import { equipmentGrade, equipmentOperatingWell, equipmentWorkflowStatus } from '../src/lib/equipmentCondition.ts';

test('catalogue grade filter and dashboard respect confirmed facts separately from workflow', () => {
  const broken = { status: 'Tốt', verifiedCondition: { qualityGrade: 'Kém phẩm chất', operatingCondition: 'Không sử dụng được' } };
  assert.equal(equipmentGrade(broken), 'Kém phẩm chất');
  assert.equal(equipmentOperatingWell(broken), false);
  assert.equal(equipmentWorkflowStatus(broken), null);
  assert.equal(equipmentGrade({ status: 'Tốt', verifiedCondition: { operatingCondition: 'Hoạt động hạn chế' } }), 'Chưa đánh giá');
  for (const status of ['Đang sửa chữa', 'Thanh lý']) {
    const asset = { status, verifiedCondition: { qualityGrade: 'Còn tốt' } };
    assert.equal(equipmentWorkflowStatus(asset), status);
    assert.equal(equipmentGrade(asset), 'Còn tốt');
    assert.equal(equipmentOperatingWell(asset), false);
  }
  assert.equal(equipmentOperatingWell({ status: 'Tốt' }), true);
  assert.equal(equipmentOperatingWell({ status: null }), false);
});
