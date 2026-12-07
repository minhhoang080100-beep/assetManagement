import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';
import ExcelJS from 'exceljs';

test('quantity workbook keeps gross discrepancies, incomplete measurements and ledger links across an Excel round trip', async t => {
  const vite = await createServer({ configFile: false, envDir: false, optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null } });
  t.after(() => vite.close());
  const { inventoryWorkbook } = await vite.ssrLoadModule('/src/lib/inventoryReport.ts');
  const { inventoryQuantityCoverage, inventoryQuantityTotals } = await vite.ssrLoadModule('/src/lib/inventoryQuantityReport.ts');
  const base = { name: 'Thiết bị', mode: 'bulk', unit: 'Cái', confirmed: true, equipmentCodes: [], extraIds: [],
    inspectorName: 'Người kiểm trực tiếp', checkedBy: 'nguoinhap', checkedByName: 'Người nhập hộ' };
  const lines = [
    { ...base, reference: 'S1', mode: 'coded', equipmentCodes: ['M1'], extraIds: ['E1'], bookQuantity: 6, actualQuantity: 4, surplus: 0, shortage: 2 },
    { ...base, reference: 'S2', unit: 'cái', bookQuantity: 1, actualQuantity: 3, surplus: 2, shortage: 0 },
    { ...base, reference: 'S3', unit: 'Bộ', bookQuantity: null, actualQuantity: 0, surplus: null, shortage: null },
    { ...base, reference: 'S4', unit: 'Đôi', confirmed: false, bookQuantity: 5, actualQuantity: 2, surplus: null, shortage: null },
    { ...base, reference: 'S5', unit: '', bookQuantity: 1, actualQuantity: 1, surplus: 0, shortage: 0 },
  ];
  const audit = { _id: 'audit', status: 'Đang kiểm kê', title: 'Kiểm kê', period: '2026', department: 'Kho',
    items: [{ equipmentCode: 'M1' }, { equipmentCode: 'M2' }], extras: [{ _id: 'E1' }], quantityLines: lines };
  assert.deepEqual(inventoryQuantityCoverage(audit), { unlinkedItems: 1, unlinkedExtras: 0 });
  const totals = inventoryQuantityTotals(lines);
  assert.deepEqual(totals[0], { unit: 'Cái', lines: 2, completed: 2, book: 7, actual: 7, surplus: 2, shortage: 2 });
  assert.deepEqual(totals[1], { unit: 'Bộ', lines: 1, completed: 1, book: null, actual: 0, surplus: null, shortage: null });
  assert.deepEqual(totals[2], { unit: 'Đôi', lines: 1, completed: 0, book: 5, actual: null, surplus: null, shortage: null });
  assert.deepEqual(totals[3], { unit: 'Chưa ghi ĐVT', lines: 1, completed: 1, book: null, actual: null, surplus: null, shortage: null });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await (await inventoryWorkbook(audit)).xlsx.writeBuffer());
  const sheet = book.getWorksheet('Đối chiếu số lượng');
  assert.deepEqual(['D4','E4','F4','G4','D5','E5','F5','G5'].map(a => sheet.getCell(a).value), [null,0,null,null,5,2,null,null]);
  assert.deepEqual(['J2','K2'].map(a => sheet.getCell(a).value), ['Người kiểm trực tiếp','Người nhập hộ (nguoinhap)']);
  assert.deepEqual(['D9','E9','F9','G9'].map(a => sheet.getCell(a).value), [7,7,2,2]);
  assert.equal(book.getWorksheet('Thông tin').getCell('B13').value, 'Người kiểm trực tiếp');
  const detail = book.getWorksheet('Kết quả');
  assert.deepEqual(['O2','O3','O4'].map(a => detail.getCell(a).value), ['S1','','S1']);
});
