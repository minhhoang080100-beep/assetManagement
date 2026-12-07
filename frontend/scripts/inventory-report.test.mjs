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
      { ...base, presence: 'found', actualStatus: 'Kém phẩm chất', condition: 0, inspectorName: 'Trần Thu Hà', checkedBy: 'nv1', checkedByName: 'Người nhập hộ' },
      { ...base, equipmentCode: 'A2', presence: 'missing', inspectorName: 'Trần Thu Hà', note: 'Chờ xác minh', actualStatus: 'Tốt', condition: 100 },
      { ...base, equipmentCode: 'A3', presence: 'unchecked', actualStatus: 'Tốt', condition: 100 },
    ],
    extras: [{ _id: 'x', equipmentName: '=1+1', note: 'Phát hiện ở kệ 2', inspectorName: 'Ngô Văn An', checkedBy: 'hcth' }],
  };
  const workbook = await inventoryWorkbook(audit);
  const reopened = new ExcelJS.Workbook();
  await reopened.xlsx.load(await workbook.xlsx.writeBuffer());
  const details = reopened.getWorksheet('Kết quả');
  assert.equal(details.rowCount, 5);
  assert.equal(details.getCell('H2').value, 0);
  assert.equal(details.getCell('L2').value, 'Người nhập hộ (nv1)');
  assert.equal(details.getCell('N1').value, 'Họ tên người kiểm kê');
  assert.deepEqual(['N2', 'N3', 'N4', 'N5'].map(cell => details.getCell(cell).value),
    ['Trần Thu Hà', 'Trần Thu Hà', '', 'Ngô Văn An']);
  const inspectorRows = reopened.getWorksheet('Thông tin').getSheetValues()
    .filter(row => row?.[1] === 'Họ tên người kiểm kê');
  assert.deepEqual(inspectorRows.map(row => row[2]), ['Trần Thu Hà', 'Ngô Văn An']);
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
    items: [{ ...base, actualStatus: 'Tốt', condition: 75, checkedBy: 'hcth', checkedByName: 'Hành chính tổng hợp' }], extras: [] });
  assert.equal(legacy.rows[0].result, 'Kết quả lưu trước đây');
  assert.equal(legacy.rows[0].condition, 75);
  assert.equal(legacy.rows[0].inspector, '');
  assert.deepEqual(legacy.inspectors, []);
  const recounted = inventoryReport({ ...audit, inventoryVersion: undefined, status: 'Hoàn tất',
    items: [audit.items[0]], extras: [] });
  assert.match(recounted.summary, /Đã thấy: 1/);
});

test('product reports show one quantity per product and keep any observed serials traceable', async t => {
  const vite = await createServer({ configFile: false, envDir: false, optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null } });
  t.after(() => vite.close());
  const { inventoryReport, inventoryWorkbook } = await vite.ssrLoadModule('/src/lib/inventoryReport.ts');
  const department = 'Hội trường';
  const group = { key: 'chairs', name: 'Ghế xếp', department, equipmentCodes: ['C1', 'C2', 'C3'],
    individualFound: 1, individualMissing: 0,
    count: { actualQuantity: 2, inspectorName: 'Người đếm ghế', checkedBy: 'nguoinhap', note: 'Đếm tại hội trường' } };
  const items = group.equipmentCodes.map(code => ({
    equipmentCode: code, equipmentName: group.name, department, presence: code === 'C2' ? 'found' : 'unchecked',
    ...(code === 'C2' && { inspectorName: 'Người kiểm mã', actualStatus: 'Tốt', condition: 80 }),
  }));
  items.push({ equipmentCode: 'T1', equipmentName: 'Bàn', department, presence: 'unchecked' });
  const audit = { _id: 'test', department, title: 'Kiểm kê', period: '2026', inventoryVersion: 2,
    status: 'Đang kiểm kê', items, extras: [], productGroups: [group] };
  const report = inventoryReport(audit);
  assert.equal(report.rows.length, 2);
  assert.deepEqual(report.rows.map(r => [r.name, r.catalogQuantity, r.verifiedQuantity]), [['Ghế xếp', 3, 2], ['Bàn', 1, null]]);
  assert.match(report.rows[0].exception, /Thiếu 1 so với danh mục/);
  assert.match(report.summary, /Chưa kiểm: 1/);
  assert.equal(report.rows[0].by, 'nguoinhap');
  assert.deepEqual(report.inspectors, ['Người kiểm mã', 'Người đếm ghế']);
  assert.deepEqual(report.observedGroupedItems.map(r => r.code), ['C2']);
  assert.deepEqual(report.itemRows.map(r => r.result), ['Đã đếm theo nhóm', 'Đã thấy', 'Đã đếm theo nhóm', 'Chưa kiểm']);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await (await inventoryWorkbook(audit)).xlsx.writeBuffer());
  const main = book.getWorksheet('Kết quả');
  assert.equal(main.rowCount, 3);
  assert.deepEqual(['O2','P2','O3','P3'].map(a => main.getCell(a).value), [3, 2, 1, null]);
  assert.equal(book.getWorksheet('Chi tiết theo mã').getCell('D4').value, 'Đã đếm theo nhóm');
  const entirelyUnchecked = { ...audit, items: items.map(item => ({ ...item, presence: 'unchecked' })) };
  function withCount(value) {
    return inventoryReport({ ...entirelyUnchecked, productGroups: [{ ...group, individualFound: 0,
      count: value === null ? undefined : { actualQuantity: value } }] }).rows[0];
  }
  assert.equal(withCount(null).verifiedQuantity, null);
  assert.equal(withCount(0).verifiedQuantity, 0);
  assert.match(withCount(0).exception, /Thiếu 3/);
  assert.match(withCount(4).exception, /Thừa 1/);
});
