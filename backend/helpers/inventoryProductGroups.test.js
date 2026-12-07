import assert from 'node:assert/strict';
import test from 'node:test';
import { FLAT_DEPARTMENTS } from './departments.js';
import { inventoryReportView } from './inventoryAccess.js';
import { inventoryProductPreview } from './inventorySnapshotProducts.js';

const hcth = { role: 'HCTH' };
const name = 'Máy in văn phòng';
const item = (department, equipmentCode, equipmentName = name, specs) =>
  ({ department, equipmentCode, equipmentName, ...(specs && { specs }), presence: 'unchecked' });

test('all configured departments display repeated products for full and selected inventory reports', () => {
  for (const department of FLAT_DEPARTMENTS) {
    const items = [item(department, 'A1', name, 'Laser A4'),
      item(department, 'A2', ' MÁY  IN VĂN PHÒNG '.normalize('NFD'), 'laser  a4'),
      item(department, 'A3', name, 'Laser A3')];
    const reader = { role: 'USER', department };
    const preview = inventoryProductPreview([...items].reverse());
    assert.deepEqual(preview.map(row => [row.name, row.specs, row.quantity]), [
      [name, 'Laser A4', 2], [name, 'Laser A3', 1],
    ], department);
    for (const creationScope of ['department', 'selection']) {
      const snapshot = { department, creationScope, status: 'Đang kiểm kê', items };
      const report = inventoryReportView(snapshot, hcth);
      assert.equal(report.productGroups.length, 2, department);
      assert.deepEqual(report.productGroups[0].equipmentCodes, ['A1', 'A2'], department);
      assert.deepEqual(report.productGroups[1].equipmentCodes, ['A3'], department);
      assert.equal(report.inventoryMode, 'quantity');
      assert.deepEqual(inventoryReportView(snapshot, reader).productGroups, report.productGroups, department);
      assert.equal(inventoryReportView(snapshot, reader).canRecord, false);
    }
  }
});

test('an older mixed-unit report preserves separate physical totals for departments with the same product', () => {
  const departments = ['Cửa Lò - Phòng Kỹ thuật', 'Bến Thủy - Phòng Kỹ thuật', 'Văn phòng Cảng - Phòng Kỹ thuật'];
  const report = { department: departments[0], status: 'Hoàn tất',
    items: departments.flatMap((department, i) => [item(department, i + '-01'), item(department, i + '-02')]) };
  const groups = inventoryReportView(report, hcth).productGroups;
  assert.deepEqual(groups.map(g => [g.department, g.equipmentCodes]),
    departments.map((department, i) => [department, [i + '-01', i + '-02']]));
  const observed = { key: groups[1].key, equipmentCodes: groups[1].equipmentCodes, actualQuantity: 0, inspectorName: 'Người kiểm' };
  const saved = inventoryReportView({ ...report, productCounts: [observed] }, hcth);
  assert.deepEqual(saved.productGroups.map(group => group.count?.actualQuantity), [undefined, 0, undefined]);
  assert.equal(saved.canRecord, false);
});
