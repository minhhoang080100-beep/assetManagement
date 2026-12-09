import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { cleanDepartmentName, FLAT_DEPARTMENTS } from '../../backend/helpers/departments.js';
import { ledgerTemplate, readLedgerWorkbook } from '../src/lib/inventoryLedgerImport.ts';

const department = 'Cửa Lò - Phòng Kỹ thuật';
const audit = {
  period: 'Cuối năm 2026', department, creationScope: 'department',
  items: ['A01', 'A02'].map(equipmentCode => ({ equipmentCode, department })),
};
const fileFor = async workbook => new File([await workbook.xlsx.writeBuffer()], 'so-ke-toan.xlsx');

test('the report template round-trips missing, zero and positive book figures and the exact coded asset identifiers', async () => {
  const book = await ledgerTemplate(audit);
  const sheet = book.getWorksheet('Sổ kế toán');
  assert.deepEqual(sheet.getRow(4).values.slice(1), ['Tham chiếu dòng sổ', 'Tên tài sản', 'Số lượng theo sổ kế toán', 'Cách kiểm', 'Mã thiết bị']);
  sheet.addRows([
    ['01', 'Ghế phòng họp', null, 'Theo lô'],
    ['02', 'Máy in', { formula: '2-2', result: 0 }, 'Theo mã', 'A01;\n A02'],
    ['03', 'Bộ bàn', 5],
  ]);
  const file = await fileFor(book);
  const result = await readLedgerWorkbook(file, audit);
  assert.equal(result.referenceOnly, false);
  assert.equal(result.historicalCounts, undefined);
  assert.deepEqual(result.lines.map(row => [row.reference, row.name, row.unit, row.bookQuantity, row.mode, row.equipmentCodes]), [
    ['01', 'Ghế phòng họp', undefined, null, 'bulk', []], ['02', 'Máy in', undefined, 0, 'coded', ['A01', 'A02']],
    ['03', 'Bộ bàn', undefined, 5, 'coded', []],
  ]);
  for (const fields of [{ period: 'Quý I/2026' }, { department: 'Bến Thủy - Phòng Kỹ thuật' }]) {
    await assert.rejects(readLedgerWorkbook(file, { ...audit, ...fields }), /Kỳ kiểm kê hoặc đơn vị/);
  }
  await assert.rejects(readLedgerWorkbook(file, { ...audit, quantityLines: [{ reference: '02', equipmentCodes: [] }] }), /Trùng tham chiếu/);
  const imported = { ...audit, items: [{ equipmentCode: 'CNT-TB-CL-KTH-001', importedCode: 'a01', department }, audit.items[1]] };
  assert.deepEqual((await readLedgerWorkbook(file, imported)).lines[1].equipmentCodes, ['CNT-TB-CL-KTH-001', 'A02']);
  sheet.addRow(['04', 'Máy in', 1, 'Theo mã', 'CNT-TB-CL-KTH-001']);
  await assert.rejects(readLedgerWorkbook(await fileFor(book), imported), /đã thuộc một dòng sổ/);
});

test('optional units in older templates are read by header while required headers are verified', async () => {
  const book = await ledgerTemplate(audit);
  const sheet = book.getWorksheet('Sổ kế toán');
  sheet.getRow(4).values = ['Tham chiếu dòng sổ', 'Tên tài sản', 'ĐVT', 'Số lượng theo sổ kế toán', 'Cách kiểm', 'Mã thiết bị'];
  sheet.addRow(['S1', 'Bộ bàn', 'bộ', 2, 'Theo mã', 'A01']);
  const expected = { reference: 'S1', name: 'Bộ bàn', unit: 'bộ', bookQuantity: 2, mode: 'coded', equipmentCodes: ['A01'], extraIds: [] };
  assert.deepEqual((await readLedgerWorkbook(await fileFor(book), audit)).lines, [expected]);
  sheet.getRow(4).values = ['Mã thiết bị', 'Tên tài sản', 'Số lượng theo sổ kế toán', 'Cách kiểm', 'Tham chiếu dòng sổ', 'ĐVT'];
  sheet.getRow(5).values = ['A01', 'Bộ bàn', 2, 'Theo mã', 'S1', 'bộ'];
  assert.deepEqual((await readLedgerWorkbook(await fileFor(book), audit)).lines, [expected]);
  sheet.getCell('C4').value = null;
  await assert.rejects(readLedgerWorkbook(await fileFor(book), audit), /thiếu cột “Số lượng theo sổ kế toán”/);
});

test('quantity import identifies the worksheet cell or row when the ledger cannot be safely appended', async () => {
  const book = await ledgerTemplate(audit);
  const sheet = book.getWorksheet('Sổ kế toán');
  sheet.addRow(['S1', 'Ghế', 1, 'Theo mã', 'A01']);
  const testRow = async (values, expected) => {
    sheet.getRow(6).values = values;
    await assert.rejects(readLedgerWorkbook(await fileFor(book), audit), expected);
  };
  await testRow(['S2', 'Bàn', -1, 'Theo lô'], /C6/);
  await testRow(['S2', 'Bàn', 1.5, 'Theo lô'], /C6/);
  await testRow(['S2', 'Bàn', { formula: '2+2' }, 'Theo lô'], /C6/);
  await testRow(['s1', 'Bàn', 0], /Trùng tham chiếu/);
  await testRow(['S2', 'Bàn', 0, 'Theo lô', 'A02'], /Dòng 6 theo lô/);
  await testRow(['S2', 'Bàn', 0, 'Theo mã', 'A01'], /Mã A01 đã thuộc/);
  await testRow(['S2', 'Bàn', 0, 'Theo mã', 'X'], /Mã X không thuộc/);
  await testRow(['S2', 'Đ'.repeat(501), 0], /tên tối đa 500/);
  const unknown = new ExcelJS.Workbook();
  unknown.addWorksheet('CL').getCell('A1').value = 'Sổ khác';
  await assert.rejects(readLedgerWorkbook(await fileFor(unknown), audit), /khác sổ gốc/);
});

test('the template detects when long Vietnamese names exceed the API request size within a 1000-line batch', async () => {
  const book = await ledgerTemplate(audit);
  const sheet = book.getWorksheet('Sổ kế toán');
  const name = 'ế'.repeat(490);
  for (let i = 1; i <= 1000; i++) sheet.addRow([String(i), name, 2, 'Theo lô']);
  await assert.rejects(readLedgerWorkbook(await fileFor(book), audit), /1 MiB/);
});

const original = new URL('../../Kiểm kê 2024.xlsx', import.meta.url);
test('the 2024 workbook matches all source groups, departments and coded assets while annual counts stay historical', {
  skip: !existsSync(original) && 'Sổ gốc kiểm kê 2024 được lưu riêng tại đơn vị.',
}, async () => {
  const bytes = await readFile(original);
  const file = new File([bytes], 'Kiểm kê 2024.xlsx');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  const sheet = workbook.getWorksheet('CL');
  const byDepartment = new Map(FLAT_DEPARTMENTS.map(unit => [unit, []]));
  const totals = { groups: 0, book: 0, actual: 0, surplus: 0, shortage: 0, bookOnly: 0 };
  sheet.eachRow((row, index) => {
    if (index < 4 || row.getCell('G').value === null) return;
    const book = row.getCell('G').value, actual = row.getCell('I').value;
    const unit = row.getCell('A').text + ' - ' + cleanDepartmentName(row.getCell('B').text);
    const codes = Array.from({ length: actual }, (_, i) =>
      'KK24-' + String(index).padStart(4, '0') + '-' + String(i + 1).padStart(3, '0'));
    byDepartment.get(unit).push({ reference: 'CL!G' + index, book, actual, codes, name: row.getCell('C').text.trim(), unit: row.getCell('E').text.trim() });
    totals.groups++; totals.book += book; totals.actual += actual;
    totals.surplus += Math.max(0, actual - book); totals.shortage += Math.max(0, book - actual);
    if (actual === 0) totals.bookOnly++;
  });
  assert.equal(byDepartment.size, 41);
  assert.deepEqual(totals, { groups: 535, book: 972, actual: 955, surplus: 120, shortage: 137, bookOnly: 15 });
  for (const [unit, groups] of byDepartment) {
    assert.ok(groups.length > 0, unit);
    const items = groups.flatMap(group => group.codes.map(equipmentCode => ({ equipmentCode, department: unit })));
    const result = await readLedgerWorkbook(file, { ...audit, department: unit, items, period: 'Kiểm kê cuối năm 2024' });
    assert.equal(result.referenceOnly, false, unit);
    assert.deepEqual(result.historicalCounts, groups.map(group => group.actual), unit);
    assert.deepEqual(result.lines, groups.map(group => ({
      reference: group.reference, name: group.name, bookQuantity: group.book, mode: 'coded', unit: group.unit, equipmentCodes: group.codes, extraIds: [],
    })), unit);
  }
  for (const period of ['2026', '2024 – 2026', 'Quý I/2024']) {
    const result = await readLedgerWorkbook(file, { ...audit, items: [], period });
    assert.equal(result.referenceOnly, true, period);
    assert.ok(result.lines.length > 0);
    assert.ok(result.lines.every(line => !('countedQuantity' in line) && !('confirmed' in line)));
  }
});
