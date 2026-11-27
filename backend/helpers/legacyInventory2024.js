import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { cleanDepartmentName, FLAT_DEPARTMENTS } from './departments.js';

export const inventory2024File = 'Kiểm kê 2024.xlsx';
export const inventory2024Batch = 'kiem-ke-2024/CL';
const grades = ['Còn tốt 100%', 'Kém phẩm chất', 'Mất phẩm chất'];

function requireSource(valid, message) {
  if (!valid) throw new Error(`Sổ kiểm kê 2024: ${message}`);
}

function qualityOf(cells, excelRow) {
  const populated = cells.slice(14, 17).flatMap((value, index) => value == null ? [] : [{ index, value }]);
  if (!populated.length) return null;
  const [{ index, value }] = populated;
  requireSource(populated.length === 1 && Number.isFinite(value) && value >= 0 && value <= 1,
    `phẩm chất không hợp lệ ở dòng ${excelRow}.`);
  return { index, condition: Math.round(100 * value), excelRow };
}

function readGroups(sheet) {
  const groups = [];
  const sourceRows = [];
  sheet.eachRow((row, excelRow) => {
    if (excelRow < 4) return;
    const cells = Array.from({ length: 17 }, (_, i) => row.getCell(i + 1).value);
    if (cells.every(cell => cell == null)) return;
    const values = cells.map(cell => cell != null && typeof cell === 'object' ? cell.result : cell);
    const [site, unit, rawName] = values;
    const department = `${site} - ${cleanDepartmentName(unit)}`;
    requireSource(FLAT_DEPARTMENTS.includes(department) && typeof rawName === 'string' && rawName.trim(),
      `đơn vị hoặc tên tài sản không hợp lệ ở dòng ${excelRow}.`);
    const name = rawName.trim();
    const quality = qualityOf(values, excelRow);
    const book = values[6];
    const actual = values[8];
    sourceRows.push({ excelRow, cells });
    if (actual == null) {
      const group = groups.at(-1);
      requireSource(book == null && quality && group?.department === department && group.name === name,
        `không xác định được nhóm tài sản cho dòng ${excelRow}.`);
      group.qualities.push(quality);
      group.lastRow = excelRow;
    } else {
      requireSource(Number.isSafeInteger(book) && book >= 0 && Number.isSafeInteger(actual) && actual >= 0,
        `số lượng không hợp lệ ở dòng ${excelRow}.`);
      groups.push({ excelRow, lastRow: excelRow, department, name, book, actual, qualities: [quality] });
    }
  });
  return { groups, sourceRows };
}

function makeAsset(group, index, importedAt) {
  const { excelRow, lastRow, qualities, actual, book } = group;
  // A group with more individual readings than assets cannot be assigned reliably.
  const quality = qualities.length === 1 ? qualities[0] : qualities.length <= actual ? qualities[index] : null;
  const range = lastRow === excelRow ? excelRow : `${excelRow}–${lastRow}`;
  const unit = index + 1;
  const parts = [
    `${inventory2024File}, trang CL, dòng ${range}. Theo sổ: ${book}, thực kiểm năm 2024: ${actual}.`,
  ];
  if (quality) {
    const cell = `${'OPQ'[quality.index]}${quality.excelRow}`;
    parts.push(`Phẩm chất trong file: ${grades[quality.index]}, ${quality.condition}% (ô ${cell}).`);
  } else if (qualities.length > actual) {
    parts.push(`Chờ đối chiếu: ${qualities.length} dòng phẩm chất cho ${actual} tài sản thực kiểm.`);
  } else {
    parts.push('Chưa có thông tin phẩm chất cho đơn vị tài sản này.');
  }
  parts.push(`Mã nội bộ thứ ${unit}/${actual} của dòng ${excelRow}.`);
  return {
    code: `KK24-${String(excelRow).padStart(4, '0')}-${String(unit).padStart(3, '0')}`,
    name: group.name,
    department: group.department,
    status: quality ? (quality.index === 0 ? 'Tốt' : 'Kém phẩm chất') : null,
    condition: quality?.condition ?? null,
    price: null,
    history: [{ date: importedAt, type: 'Kiểm kê', description: parts.join(' '), sourceId: `${inventory2024Batch}/${excelRow}/${unit}` }],
  };
}

export async function parseInventory2024(bytes) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  const sheet = workbook.getWorksheet('CL');
  const expected = { A1: 'Đơn vị', B1: 'Bộ Phận', G1: 'Theo sổ kế toán', G3: 'Số lượng',
    I1: 'Theo kiểm kê', I3: 'Số lượng', O2: grades[0], P2: grades[1], Q2: grades[2] };
  requireSource(workbook.worksheets.length === 1 && sheet && Object.entries(expected)
    .every(([cell, name]) => sheet.getCell(cell).value === name), 'bố cục bảng nguồn đã thay đổi.');
  const { groups, sourceRows } = readGroups(sheet);
  const bookCount = groups.reduce((sum, group) => sum + group.book, 0);
  const assetCount = groups.reduce((sum, group) => sum + group.actual, 0);
  // This seed reconstructs the reconciled 2024 register. Reject a truncated copy before any database writes.
  requireSource(sourceRows.length === 570 && groups.length === 535 && bookCount === 972 && assetCount === 955,
    'số dòng hoặc số lượng không khớp nguồn đã đối chiếu (570 dòng, 972 theo sổ, 955 thực kiểm).');
  const importedAt = new Date();
  const assets = groups.flatMap(group => Array.from({ length: group.actual }, (_, index) => makeAsset(group, index, importedAt)));
  const receipt = {
    _id: inventory2024Batch, file: inventory2024File, sheet: sheet.name, importedAt,
    sha256: createHash('sha256').update(bytes).digest('hex'), assetCount, bookCount,
    rowCount: sourceRows.length, rows: sourceRows,
  };
  return { assets, receipt };
}
