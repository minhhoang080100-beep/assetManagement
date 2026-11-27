import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('official print forms preserve complete department groups, history sources and blanks', async t => {
  const vite = await createServer({ envDir: false, server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => vite.close());
  const { EquipmentRegisterPrint, EquipmentCardPrint } = await vite.ssrLoadModule('/src/components/templates/EquipmentRegisterPrint.tsx');
  const rows = Array.from({ length: 27 }, (_, i) => ({ code: `TB-${i}`, name: `Thiết bị ${i}`, department: i % 2 ? 'Kho A' : 'Kho B', condition: 0 }));
  const list = renderToStaticMarkup(createElement(EquipmentRegisterPrint, { equipment: rows }));
  assert.equal(list.match(/BM\.HCTH\.05\.05/g).length, 2);
  assert.equal(list.match(/Người theo dõi/g).length, 2);
  assert.equal(list.match(/<td>0%<\/td>/g).length, 27);
  for (const row of rows) assert.ok(list.includes(`<td>${row.code}</td>`));
  const equipment = { ...rows[0], _id: 'asset-a', custodianName: 'Người sử dụng A', accessories: 'Cáp nguồn', history: [
    { type: 'Sửa chữa', date: '2026-02-04', sourceId: 'repair:r1', description: 'mô tả sửa' },
    { type: 'Bảo dưỡng', date: '2026-01-10', sourceId: 'maintenance:p1:i1', description: 'mô tả bảo dưỡng' },
    { type: 'Thay thế linh kiện', date: '', description: 'ghi nhận cũ' },
    { type: 'Sửa chữa', date: '2026-02-07', sourceId: 'repair:r2', description: 'nội dung đã lưu trước đây' },
    { type: 'Nhập kho', date: '2025-10-01', description: 'ngoài phạm vi bảng bảo dưỡng' },
  ] };
  const repairs = [{ _id: 'r1', equipmentId: 'asset-a', equipmentCode: equipment.code, reqCode: 'SC-1', performedBy: 'Thợ A', solution: 'Thay quạt', acceptance: { testResult: 'Đạt' } },
    { _id: 'r2', equipmentId: 'asset-b', equipmentCode: equipment.code, performedBy: 'Sai liên kết' }];
  const plans = [{ _id: 'p1', items: [{ _id: 'i1', equipmentId: 'asset-a', content: 'Hiệu chỉnh', performedBy: 'Đơn vị B', result: 'Hoạt động tốt' }] }];
  const card = renderToStaticMarkup(createElement(EquipmentCardPrint, { equipment, repairs, plans }));
  for (const label of ['BM.HCTH.05.06', 'Trưởng phòng HCTH', 'Người lập biểu', 'Người sử dụng A', 'Cáp nguồn', 'Thay quạt', 'Thợ A', 'Đạt', 'SC-1', 'Hiệu chỉnh', 'Đơn vị B', 'Hoạt động tốt', 'ghi nhận cũ', 'nội dung đã lưu trước đây']) assert.ok(card.includes(label), label);
  assert.ok(!card.includes('Sai liên kết') && !card.includes('ngoài phạm vi bảng bảo dưỡng'));
  assert.ok(!card.includes('Invalid Date') && !card.includes('undefined'));
});
