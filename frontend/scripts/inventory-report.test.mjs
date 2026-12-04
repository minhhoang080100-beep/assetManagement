import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';
import ExcelJS from 'exceljs';

test('inventory workbook preserves unknowns, counts, exceptions and the saved report identity', async t => {
  const vite = await createServer({
    configFile: false,
    envDir: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
  });
  t.after(() => vite.close());
  const { inventoryReport, inventoryWorkbook } = await vite.ssrLoadModule('/src/lib/inventoryReport.ts');
  const base = { equipmentCode: 'A1', equipmentName: 'Máy đo', department: 'Kho', bookStatus: 'Tốt', bookCondition: 88 };
  const audit = {
    _id: 'audit-1', title: 'Cuối năm', period: '2026', inventoryVersion: 2,
    revision: 8, department: 'Kho', status: 'Đang kiểm kê', createdAt: '2026-11-25',
    items: [
      { ...base, presence: 'found', actualStatus: 'Kém phẩm chất', condition: 0, checkedBy: 'nv1', checkedByName: 'Người kiểm đếm' },
      { ...base, equipmentCode: 'A2', presence: 'missing', note: 'Chờ xác minh', actualStatus: 'Tốt', condition: 100 },
      { ...base, equipmentCode: 'A3', presence: 'unchecked', actualStatus: 'Tốt', condition: 100 },
    ],
    extras: [{ _id: 'x', equipmentName: '=1+1', note: 'Phát hiện ở kệ 2', checkedBy: 'hcth' }],
  };
  const workbook = await inventoryWorkbook(audit);
  const reopened = new ExcelJS.Workbook();
  await reopened.xlsx.load(await workbook.xlsx.writeBuffer());
  const details = reopened.getWorksheet('Kết quả');
  assert.equal(details.rowCount, 5);
  assert.equal(details.getCell('H2').value, 0);
  assert.equal(details.getCell('L2').value, 'Người kiểm đếm (nv1)');
  assert.equal(details.getCell('D3').value, 'Không tìm thấy');
  assert.equal(details.getCell('H3').value, null);
  assert.equal(details.getCell('D4').value, 'Chưa kiểm');
  assert.equal(details.getCell('H4').value, null);
  assert.equal(details.getCell('B5').value, '=1+1');
  assert.equal(details.getCell('D5').value, 'Ngoài sổ');
  assert.equal(details.getCell('L5').value, 'hcth');
  assert.equal(reopened.worksheets[0].getCell('B3').value, audit._id);
  assert.match(inventoryReport(audit).summary, /Đã thấy: 1 · Không tìm thấy: 1 · Chưa kiểm: 1 · Ngoài sổ: 1/);
  const legacy = inventoryReport({ ...audit, inventoryVersion: undefined, status: 'Hoàn tất',
    items: [{ ...base, actualStatus: 'Tốt', condition: 75 }], extras: [] });
  assert.equal(legacy.rows[0].result, 'Kết quả lưu trước đây');
  assert.equal(legacy.rows[0].condition, 75);
  const recounted = inventoryReport({ ...audit, inventoryVersion: undefined, status: 'Hoàn tất',
    items: [audit.items[0]], extras: [] });
  assert.match(recounted.summary, /Đã thấy: 1/);
});
