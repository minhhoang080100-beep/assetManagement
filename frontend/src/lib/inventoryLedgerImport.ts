import type { Worksheet } from 'exceljs';
import type { InventoryAudit, InventoryQuantityDefinition } from './types';
import { readWorkbookCell } from './excel.ts';
import { normalizeTag } from './inventoryDeviceNames.ts';

const sheetName = 'Sổ kế toán';
const headers = ['Tham chiếu dòng sổ', 'Tên tài sản', 'Số lượng theo sổ kế toán', 'Cách kiểm', 'Mã thiết bị'];
const normalize = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi');
const referenceKey = (value: string) => value.trim().normalize('NFC').toLocaleLowerCase('vi');
const original2024Digest = '563e0c7cc13362f49b88c24243d55282b8224167e27f4cdcae50d2c66c18907a';

export interface InventoryLedgerPreview {
  lines: InventoryQuantityDefinition[];
  historicalCounts?: number[];
  referenceOnly: boolean;
}

export async function ledgerTemplate(audit: InventoryAudit) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 4 }] });
  sheet.addRows([['Kỳ kiểm kê', audit.period], ['Đơn vị', audit.department], [], headers]);
  [26, 45, 29, 20, 50].forEach((width, i) => { sheet.getColumn(i + 1).width = width; });
  sheet.getRow(4).font = { bold: true };
  sheet.getCell('A4').note = 'Nhập mã dòng hoặc số sổ kèm dòng để đối chiếu chứng từ trong kỳ.';
  sheet.getCell('C4').note = 'Để trống khi chưa có số kế toán. Giá trị 0 có nghĩa là đã xác định bằng không.';
  sheet.getCell('D4').note = 'Nhập Theo mã hoặc Theo lô. Ô trống được hiểu là Theo mã, có thể gắn thiết bị sau.';
  sheet.getCell('E4').note = 'Với dòng theo mã, mỗi mã trên một dòng trong ô hoặc phân cách bằng dấu chấm phẩy.';
  return workbook;
}

function quantity(value: string | number | null, address: string) {
  if (value === null) return null;
  const n = typeof value === 'number' ? value : /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(address + ' cần số nguyên không âm hoặc ô trống.');
  return n;
}

function currentLines(sheet: Worksheet, audit: InventoryAudit): InventoryQuantityDefinition[] {
  const metadata = (address: string) => normalize(String(readWorkbookCell(sheet.getCell(address), address) ?? ''));
  if (metadata('A1') !== 'kỳ kiểm kê' || metadata('B1') !== normalize(audit.period)
    || metadata('A2') !== 'đơn vị' || metadata('B2') !== normalize(audit.department ?? '')) {
    throw new Error('Kỳ kiểm kê hoặc đơn vị trong tệp khác với biên bản. Hãy tải mẫu từ đúng biên bản.');
  }
  const columns = new Map<string, number>();
  sheet.getRow(4).eachCell((cell, col) => {
    const key = normalize(cell.text);
    if (columns.has(key)) throw new Error('Tiêu đề cột bị trùng ở dòng 4.');
    columns.set(key, col);
  });
  const indexes = headers.map(label => {
    const index = columns.get(normalize(label));
    if (!index) throw new Error('Dòng 4 thiếu cột “' + label + '”. Hãy dùng mẫu sổ kế toán của biên bản.');
    return index;
  });
  const unitColumn = columns.get(normalize('ĐVT'));
  const lines: InventoryQuantityDefinition[] = [];
  sheet.eachRow((row, index) => {
    if (index <= 4) return;
    const values = indexes.map(col => { const cell = row.getCell(col); return readWorkbookCell(cell, cell.address); });
    const unitCell = unitColumn ? row.getCell(unitColumn) : undefined;
    const unit = unitCell ? readWorkbookCell(unitCell, unitCell.address) : null;
    if (unit === null && values.every(value => value === null)) return;
    const [ref, name, book, rawMode, rawCodes] = values;
    const reference = String(ref ?? '').trim();
    if (!reference || typeof name !== 'string') throw new Error('Dòng ' + index + ' thiếu tham chiếu dòng sổ hoặc tên tài sản.');
    const modeText = normalize(String(rawMode ?? ''));
    if (!['', 'theo mã', 'theo lô'].includes(modeText)) throw new Error('Dòng ' + index + ': Cách kiểm phải là Theo mã hoặc Theo lô.');
    const mode = modeText === 'theo lô' ? 'bulk' : 'coded';
    const equipmentCodes = String(rawCodes ?? '').split(/[;\n]/).map(code => code.trim()).filter(Boolean);
    if (mode === 'bulk' && equipmentCodes.length) throw new Error('Dòng ' + index + ' theo lô đang có mã thiết bị. Chọn một cách kiểm cho dòng này.');
    lines.push({ reference, name, ...(unit !== null && { unit: String(unit) }),
      bookQuantity: quantity(book, row.getCell(indexes[2]).address), mode, equipmentCodes, extraIds: [] });
  });
  return lines;
}

// The original 2024 register uses department labels that predate the catalog.
function historicalDepartment(site: string, department: string) {
  const labels: Record<string, string> = {
    'p.cđ -> p.an toàn)': 'Phòng An toàn', 'kế toán tổng hợp': 'Phòng Kế toán tổng hợp',
    'phòng p.giám đốc': 'Phòng Phó Giám đốc', 'phòng khkd': 'Phòng Kế hoạch Kinh doanh', 'phòng quỷ': 'Phòng Quỹ',
  };
  const key = normalize(department);
  return normalize(site + ' - ' + (labels[key] || key.replace(/^p\.\s*/, 'phòng ')));
}

function historicalLines(sheet: Worksheet, audit: InventoryAudit): InventoryLedgerPreview {
  const lines: InventoryQuantityDefinition[] = [], historicalCounts: number[] = [];
  const unit = normalize(audit.department ?? '');
  const codesByRow = new Map<number, string[]>();
  for (const item of audit.items) {
    const source = /^KK24-(\d{4})-\d{3}$/i.exec(item.importedCode || item.legacyCode || item.equipmentCode);
    if (source && item.department === audit.department) {
      const row = Number(source[1]);
      const codes = codesByRow.get(row) ?? [];
      codes.push(item.equipmentCode);
      codesByRow.set(row, codes);
    }
  }
  sheet.eachRow((row, i) => {
    if (i < 4 || historicalDepartment(row.getCell(1).text, row.getCell(2).text) !== unit) return;
    const book = row.getCell(7).value, actual = row.getCell(9).value;
    if (book == null && actual == null) return; // Continuation row with a condition reading.
    if (typeof book !== 'number' || typeof actual !== 'number') throw new Error('Dữ liệu số lượng không hợp lệ tại CL, dòng ' + i);
    lines.push({ reference: 'CL!G' + i, name: row.getCell(3).text.trim(), unit: row.getCell(5).text.trim(),
      bookQuantity: book, mode: 'coded', equipmentCodes: codesByRow.get(i) ?? [], extraIds: [] });
    historicalCounts.push(actual);
  });
  const annual2024 = /^(?:(?:kỳ )?kiểm kê )?(?:(?:cuối )?năm )?2024$/.test(normalize(audit.period));
  return { lines, historicalCounts, referenceOnly: !annual2024 };
}

export async function readLedgerWorkbook(file: File, audit: InventoryAudit): Promise<InventoryLedgerPreview> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const bytes = await file.arrayBuffer();
  await workbook.xlsx.load(bytes);
  const sheet = workbook.getWorksheet(sheetName);
  let preview: InventoryLedgerPreview;
  if (sheet) {
    preview = { lines: currentLines(sheet, audit), referenceOnly: false };
  } else {
    const legacy = workbook.getWorksheet('CL');
    if (!legacy) throw new Error('Không tìm thấy trang “Sổ kế toán”. Hãy tải mẫu của biên bản.');
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
    if (digest !== original2024Digest) throw new Error('Tệp khác sổ gốc 2024 đã đối chiếu. Hãy đưa số sổ đúng kỳ và đơn vị vào mẫu “Sổ kế toán”.');
    preview = historicalLines(legacy, audit);
  }
  if (!preview.lines.length) throw new Error('Không có dòng số lượng thuộc đơn vị này trong tệp.');
  if (preview.lines.length > 1000) throw new Error('Mỗi lần nhập tối đa 1.000 dòng sổ.');
  if (!preview.referenceOnly) {
    const refs = new Set((audit.quantityLines ?? []).map(line => referenceKey(line.reference)));
    const available = new Set(audit.items.map(item => item.equipmentCode));
    const officialCodes = new Map(audit.items.flatMap(item => [item.legacyCode, item.currentCode].flatMap(code => code ? [[code, item.equipmentCode] as const] : [])));
    const sourceCodes = new Map(audit.items.flatMap(item => item.importedCode
      ? [[normalizeTag(item.importedCode), item.equipmentCode] as const] : []));
    const used = new Set((audit.quantityLines ?? []).flatMap(line => line.equipmentCodes));
    for (const line of preview.lines) {
      if (line.reference.length > 200 || line.name.length > 500 || (line.unit?.length ?? 0) > 100) {
        throw new Error('Dòng ' + line.reference + ': Tham chiếu tối đa 200 ký tự, tên tối đa 500 và đơn vị tính tối đa 100.');
      }
      if (refs.has(referenceKey(line.reference))) throw new Error('Trùng tham chiếu dòng sổ “' + line.reference + '”.');
      refs.add(referenceKey(line.reference));
      line.equipmentCodes = line.equipmentCodes.map(tag => {
        const code = available.has(tag) ? tag : officialCodes.get(tag) ?? sourceCodes.get(normalizeTag(tag));
        if (!code) throw new Error(line.reference + ': Mã ' + tag + ' không thuộc biên bản này.');
        if (used.has(code)) throw new Error(line.reference + ': Mã ' + tag + ' đã thuộc một dòng sổ.');
        used.add(code);
        return code;
      });
    }
    const payload = JSON.stringify({ expectedRevision: audit.revision ?? 0, lines: preview.lines });
    if (new TextEncoder().encode(payload).byteLength > 1024 * 1024) {
      throw new Error('Dữ liệu dòng sổ vượt 1 MiB cho mỗi lần nhập. Hãy chia các dòng thành hai tệp cùng kỳ và đơn vị.');
    }
  }
  return preview;
}
