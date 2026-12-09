import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { equipmentWorkbookImportId, exportEquipmentWorkbook, readEquipmentWorkbook } from '../src/lib/equipmentWorkbook.ts';

async function fileWithRows(rows) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Danh mục');
  rows.forEach((row, i) => { if (row) sheet.getRow(i + 1).values = row; });
  return new File([await book.xlsx.writeBuffer()], 'catalog.xlsx');
}

test('the downloaded catalog round-trips blanks, positive prices and true zero', async t => {
  let exported;
  t.mock.method(URL, 'createObjectURL', blob => { exported = blob; return 'blob:fixture'; });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true, value: { createElement: () => ({ click() {} }) },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });
  const base = { name: 'Máy in', department: 'Cửa Lò', specs: '' };
  const expected = [
    { ...base, code: 'A', status: null, condition: null, purchaseYear: null, price: null },
    { ...base, code: 'B', status: 'Kém phẩm chất', condition: 0, purchaseYear: 2024, price: 0 },
    { ...base, code: 'C', status: 'Tốt', condition: 99.5, purchaseYear: 2025, price: 123456.75 },
  ];
  await exportEquipmentWorkbook(expected);
  assert.deepEqual(await readEquipmentWorkbook(new File([exported], 'catalog.xlsx')), expected);
  await exportEquipmentWorkbook([]);
  await assert.rejects(readEquipmentWorkbook(new File([exported], 'empty.xlsx')), /chưa có dòng thiết bị/);
});

test('template aliases accept missing optional columns and reject bad rows by worksheet row', async () => {
  const headers = ['Mã', 'Tên', 'Đơn vị', 'Phẩm chất (%)', 'Đơn giá', 'Năm mua', 'Trạng thái'];
  const valid = ['001', 'Máy quét', 'Kho'];
  const [first] = await readEquipmentWorkbook(await fileWithRows([headers, valid]));
  assert.equal(first.code, '001');
  for (const key of ['condition', 'price', 'purchaseYear', 'status']) assert.equal(first[key], null);
  const [formula] = await readEquipmentWorkbook(await fileWithRows([headers, [...valid, { formula: '1-1', result: 0 }]]));
  assert.equal(formula.condition, 0);
  for (const [invalid, label] of [
    [['X', ' ', 'Kho'], 'Tên Thiết Bị'],
    [['X', 'Máy', null], 'Đơn vị sử dụng'], [['X', 'Máy', 'Kho', 105], 'Phẩm chất (%)'],
    [['X', 'Máy', 'Kho', null, false], 'Đơn giá (đồng)'],
    [['X', 'Máy', 'Kho', null, null, '2022.2'], 'Năm sử dụng'],
    [['X', 'Máy', 'Kho', null, null, null, 'Đang sửa chữa'], 'Trạng thái'],
    [['X', 'Máy', 'Kho', null, null, null, 'Thanh lý'], 'Trạng thái'],
    [['X', { error: '#REF!' }, 'Kho'], 'Tên Thiết Bị'],
  ]) {
    const file = await fileWithRows([headers, valid, null, null, invalid]);
    await assert.rejects(readEquipmentWorkbook(file), err => err.message.includes('Dòng 5') && err.message.includes(label));
  }
  const duplicates = await fileWithRows([headers, valid, null, valid]);
  await assert.rejects(readEquipmentWorkbook(duplicates), /Dòng 4 trùng.*dòng 2/);
  const raw = await fileWithRows([['Đơn vị', 'Bộ Phận', 'Tên, nhãn hiệu', 'Mã số', 'Theo kiểm kê'], ['Cửa Lò', 'Kho', '', '', 'Số lượng']]);
  await assert.rejects(readEquipmentWorkbook(raw), /Dòng 1.*mẫu một dòng tiêu đề/);
  const conflicting = await fileWithRows([['Mã', 'Mã Thiết Bị', 'Tên', 'Đơn vị'], ['1', '2', 'Bàn', 'Kho']]);
  await assert.rejects(readEquipmentWorkbook(conflicting), /Dòng 1.*nhiều cột/);
});

test('a delivery may contain repeated unlabelled assets and optionally an original code', async () => {
  const file = await fileWithRows([
    ['Tên', 'Đơn vị', 'Mã nguồn'], ['Bàn', 'Kho'], ['Bàn', 'Kho'], ['Máy in', 'Kho', 'A-01'],
  ]);
  assert.deepEqual((await readEquipmentWorkbook(file)).map(item => item.code), ['', '', 'A-01']);
  const copy = new File([file], file.name, { lastModified: file.lastModified });
  assert.equal(await equipmentWorkbookImportId(copy), await equipmentWorkbookImportId(file));
  const next = new File([file], 'dot-mua-thu-hai.xlsx', { lastModified: file.lastModified });
  assert.notEqual(await equipmentWorkbookImportId(next), await equipmentWorkbookImportId(file));
  const conflicting = await fileWithRows([['Mã', 'Mã nguồn', 'Tên', 'Đơn vị'], ['A', 'B', 'Máy', 'Kho']]);
  await assert.rejects(readEquipmentWorkbook(conflicting), /Dòng 2 có hai mã khác nhau/);
});
