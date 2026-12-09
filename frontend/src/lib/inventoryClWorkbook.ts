import type { Cell, Worksheet } from 'exceljs';
import type { InventoryAudit } from './types';
import { formatStoredDate } from './storedDate';

export interface InventoryClRow {
  department: string;
  name: string;
  specs?: string;
  unit: string;
  book: number | null;
  actual: number | null;
  surplus: number | null;
  shortage: number | null;
  note: string;
}

type SourceRow = Omit<InventoryClRow, 'surplus' | 'shortage'>;
const normalize = (value: string) => value.trim().normalize('NFC').replace(/\s+/gu, ' ').toLocaleLowerCase('vi');

export function inventoryClInspectorNames(audit: InventoryAudit): string[] {
  const names = new Set<string>();
  function add(name?: string) {
    const value = name?.trim().normalize('NFC');
    if (value) names.add(value);
  }
  const counted = new Set<string>();
  for (const group of audit.productGroups ?? []) {
    if (!group.count) continue;
    if (group.locationCounts?.length) group.locationCounts.forEach(row => add(row.inspectorName));
    else add(group.count.inspectorName);
    for (const code of group.equipmentCodes) counted.add(code);
  }
  for (const item of audit.items) {
    if (!counted.has(item.equipmentCode) && (item.presence === 'found' || item.presence === 'missing')) add(item.inspectorName);
  }
  for (const extra of audit.extras ?? []) add(extra.inspectorName);
  for (const line of audit.quantityLines ?? []) if (line.confirmed) add(line.inspectorName);
  return [...names];
}

// Accounting lines already include all linked item, group and off-book receipts.
// Emit only unlinked physical observations after those lines.
export function inventoryClRows(audit: InventoryAudit): InventoryClRow[] {
  const department = audit.department ?? '';
  const lines = audit.quantityLines ?? [];
  const linkedCodes = new Set(lines.flatMap(line => line.equipmentCodes));
  const linkedExtras = new Set(lines.flatMap(line => line.extraIds));
  const itemsByCode = new Map(audit.items.map(item => [item.equipmentCode, item]));
  const extrasById = new Map(audit.extras?.map(extra => [extra._id, extra]));
  const groups = new Map((audit.productGroups ?? []).flatMap(group => group.equipmentCodes.map(code => [code, group] as const)));
  const rows: SourceRow[] = lines.map(line => {
    const departments = new Set(line.equipmentCodes.map(code => itemsByCode.get(code)?.department).filter(Boolean));
    const sources: {name: string; unit?: string; note?: string}[] = [];
    const seenGroups = new Set<string>();
    const codes = new Set(line.equipmentCodes);
    for (const code of codes) {
      const group = groups.get(code);
      if (group?.count) {
        if (!seenGroups.has(group.key)) {
          seenGroups.add(group.key);
          if (group.equipmentCodes.every(member => codes.has(member))) {
            sources.push({ name: [group.name, group.specs].filter(Boolean).join(' · '), unit: group.count.unit, note: group.count.note });
          } else sources.push({ name: group.name });
        }
      } else {
        const item = itemsByCode.get(code);
        const verified = item?.presence === 'found' || item?.presence === 'missing';
        sources.push({name: item?.equipmentName ?? line.name, note: verified ? item?.note : undefined});
      }
    }
    for (const id of line.extraIds) {
      const extra = extrasById.get(id);
      sources.push({name: extra?.equipmentName ?? line.name, unit: extra?.unit, note: extra?.note});
    }
    const firstUnit = sources[0]?.unit?.trim();
    const commonUnit = firstUnit && sources.every(source => normalize(source.unit ?? '') === normalize(firstUnit)) ? firstUnit : '';
    const firstGroup = groups.get(line.equipmentCodes[0]);
    const wholeGroup = firstGroup && !line.extraIds.length && firstGroup.equipmentCodes.length === codes.size
      && firstGroup.equipmentCodes.every(member => codes.has(member));
    const notes = new Set<string>();
    const lineNote = line.note?.trim();
    if (lineNote) notes.add(lineNote);
    for (const source of sources) {
      const note = source.note?.trim();
      if (note && note !== lineNote) notes.add(sources.length > 1 ? source.name + ': ' + note : note);
    }
    return {
      department: departments.size === 1 ? [...departments][0]! : department,
      name: line.name, specs: wholeGroup ? firstGroup.specs : undefined,
      unit: line.unit?.trim() || commonUnit, book: line.bookQuantity ?? null,
      actual: line.confirmed ? line.actualQuantity ?? null : null, note: [...notes].join('\n'),
    };
  });
  const seen = new Set<string>();
  for (const item of audit.items) {
    if (linkedCodes.has(item.equipmentCode)) continue;
    const group = groups.get(item.equipmentCode);
    if (group && seen.has(group.key)) continue;
    let actual: number | null = null;
    let note = '';
    if (group) {
      seen.add(group.key);
      if (group.count) {
        actual = group.count.actualQuantity;
        note = group.count.note ?? '';
      } else if (group.individualFound + group.individualMissing === group.equipmentCodes.length) {
        actual = group.individualFound;
        note = group.equipmentCodes.map(code => itemsByCode.get(code)?.note).filter(Boolean).join('\n');
      }
    } else if (item.presence === 'found' || item.presence === 'missing') {
      actual = item.presence === 'found' ? 1 : 0;
      note = item.note ?? '';
    }
    rows.push({ department: item.department || department, name: group?.name ?? item.equipmentName,
      specs: group?.specs ?? item.specs, unit: group?.count?.unit ?? '', book: null, actual, note });
  }
  for (const extra of audit.extras ?? []) {
    if (linkedExtras.has(extra._id)) continue;
    rows.push({ department, name: extra.equipmentName, unit: extra.unit ?? '', book: null, actual: extra.actualQuantity ?? 1,
      note: ['Ngoài sổ', extra.note].filter(Boolean).join(' · ') });
  }
  return rows.map(row => {
    const delta = row.book == null || row.actual == null ? null : row.actual - row.book;
    return { ...row, surplus: delta == null ? null : Math.max(0, delta), shortage: delta == null ? null : Math.max(0, -delta) };
  });
}

function groupBy<T>(values: T[], key: (value: T) => string) {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const id = key(value);
    const current = groups.get(id);
    if (current) current.push(value);
    else groups.set(id, [value]);
  }
  return groups;
}

const normalFont = { name: 'Arial', size: 10 };
const thin = { style: 'thin' as const };
const grid = { top: thin, bottom: thin, left: thin, right: thin };

function fullWidth(sheet: Worksheet, text: string, height: number, bold = false, centered = false) {
  const row = sheet.addRow([text]);
  sheet.mergeCells(row.number, 1, row.number, 19);
  row.getCell(1).font = { ...normalFont, bold };
  row.getCell(1).alignment = { horizontal: centered ? 'center' : 'left', vertical: 'middle', wrapText: true };
  row.height = height;
  return row;
}

function tableHeader(sheet: Worksheet) {
  const first = sheet.rowCount + 1;
  sheet.addRow(['STT', 'Tên, nhãn hiệu, quy cách vật tư, dụng cụ,...', 'Mã số', 'Đơn vị tính', 'Đơn giá',
    'Theo sổ kế toán', null, 'Theo kiểm kê', null, 'Chênh lệch', null, null, null, 'Phẩm chất', null, null,
    null, 'Người dùng', 'Ghi chú']);
  sheet.addRow([null, null, null, null, null, null, null, null, null, 'Thừa', null, 'Thiếu', null,
    'Còn tốt 100%', 'Kém phẩm chất', 'Mất phẩm chất']);
  sheet.addRow([null, null, null, null, null, 'Số lượng', 'Thành tiền', 'Số lượng', 'Thành tiền',
    'Số lượng', 'Thành tiền', 'Số lượng', 'Thành tiền']);
  for (const col of [1, 2, 3, 4, 5, 18, 19]) sheet.mergeCells(first, col, first + 2, col);
  for (const col of [6, 8]) sheet.mergeCells(first, col, first + 1, col + 1);
  sheet.mergeCells(first, 10, first, 13);
  for (const col of [10, 12]) sheet.mergeCells(first + 1, col, first + 1, col + 1);
  sheet.mergeCells(first, 14, first, 16);
  for (let n = first; n <= first + 2; n++) {
    const row = sheet.getRow(n);
    row.height = 19;
    for (let col = 1; col <= 19; col++) {
      const cell = row.getCell(col);
      cell.font = { ...normalFont, bold: true };
      cell.border = grid;
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    }
  }
}

function setCalculation(cell: Cell, formula: string, value: number | null) {
  cell.value = { formula, result: value ?? '' };
}

// Excel limits the height of a single row. For long source notes, keep all text
// visible on continuation rows with the quantities present only once.
function textBlocks(value: string) {
  const blocks: { text: string; height: number }[] = [];
  let lines: string[] = [];
  function append(line: string) {
    lines.push(line);
    if (lines.length === 8) {
      blocks.push({ text: lines.join(''), height: lines.length * 16 });
      lines = [];
    }
  }
  const paragraphs = value.split(/\r\n|\n|\r/u);
  for (const [index, paragraph] of paragraphs.entries()) {
    let line = paragraph;
    while (line.length > 27) {
      const at = line.lastIndexOf(' ', 27);
      const cut = at > 0 ? at + 1 : 27;
      append(line.slice(0, cut));
      line = line.slice(cut);
    }
    append(line + (index < paragraphs.length - 1 ? '\n' : ''));
  }
  if (lines.length) blocks.push({ text: lines.join(''), height: lines.length * 16 });
  return blocks;
}

function tableBody(sheet: Worksheet, rows: InventoryClRow[]) {
  let index = 0;
  for (const unitRows of groupBy(rows, row => normalize(row.unit)).values()) {
    const first = sheet.rowCount + 1;
    for (const data of unitRows) {
      const name = [data.name, data.specs].filter(Boolean).join('\n');
      const names = textBlocks(name), notes = textBlocks(data.note);
      for (let part = 0; part < Math.max(names.length, notes.length); part++) {
        const row = sheet.addRow([]);
        row.getCell(2).value = names[part]?.text || null;
        row.getCell(19).value = notes[part]?.text || null;
        if (part === 0) {
          row.getCell(1).value = ++index;
          row.getCell(4).value = data.unit || null;
          row.getCell(6).value = data.book;
          row.getCell(8).value = data.actual;
          const n = row.number;
          for (const [col, delta, result] of [[10, 'H' + n + '-F' + n, data.surplus], [12, 'F' + n + '-H' + n, data.shortage]] as const) {
            setCalculation(row.getCell(col), `IF(COUNT(F${n},H${n})=2,MAX(0,${delta}),"")`, result);
          }
        }
        row.height = Math.max(names[part]?.height ?? 0, notes[part]?.height ?? 0);
        for (let col = 1; col <= 19; col++) {
          const cell = row.getCell(col);
          cell.border = grid;
          cell.font = normalFont;
          cell.alignment = { horizontal: col === 2 || col === 19 ? 'left' : 'center', vertical: 'middle', wrapText: true };
        }
      }
    }
    const last = sheet.rowCount;
    const unit = unitRows[0].unit.trim();
    const total = sheet.addRow([null, unit ? 'Cộng (' + unit + ')' : 'Cộng (chưa ghi đơn vị tính)']);
    for (let col = 1; col <= 19; col++) {
      const cell = total.getCell(col);
      cell.border = grid;
      cell.font = { ...normalFont, bold: true };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    }
    total.height = 20;
    if (unit) {
      for (const [col, field] of [['F', 'book'], ['H', 'actual'], ['J', 'surplus'], ['L', 'shortage']] as const) {
        const values = unitRows.map(row => row[field]);
        const range = col + first + ':' + col + last;
        const sum = values.every(v => v != null) ? values.reduce((n, v) => n + v, 0) : null;
        setCalculation(total.getCell(col), `IF(COUNT(${range})=COUNT(A${first}:A${last}),SUM(${range}),"")`, sum);
      }
    }
  }
}

export async function inventoryClWorkbook(input: InventoryAudit | InventoryAudit[]) {
  const audits = Array.isArray(input) ? input : [input];
  if (!audits.length || audits.some(audit => audit.status !== 'Hoàn tất')) {
    throw new Error('Chọn biên bản đã chốt để xuất Excel theo mẫu CL.');
  }
  if (new Set(audits.map(audit => normalize(audit.period))).size !== 1) throw new Error('Các biên bản phải cùng kỳ kiểm kê.');
  if (new Set(audits.map(audit => audit._id)).size !== audits.length) throw new Error('Một biên bản chỉ được chọn một lần.');
  const seen = new Set<string>();
  for (const audit of audits) {
    const superseded = new Set((audit.productGroups ?? []).filter(group => group.count).flatMap(group => group.equipmentCodes));
    const codes = [
      ...audit.items.filter(item => item.presence === 'found' && !superseded.has(item.equipmentCode)).map(item => item.equipmentCode),
      ...(audit.extras ?? []).flatMap(extra => extra.equipmentCode ? [extra.equipmentCode] : []),
    ];
    for (const code of new Set(codes.map(normalize))) {
      if (seen.has(code)) throw new Error('Có thiết bị đã được ghi tại nhiều bộ phận. Hãy đối chiếu các biên bản trước khi xuất chung.');
      seen.add(code);
    }
  }
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.calcProperties.fullCalcOnLoad = true;
  const sheet = workbook.addWorksheet('CL', { pageSetup: { paperSize: 9, orientation: 'landscape',
    fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true } });
  // Preserve the template's A:P column coordinates. Only quantity fields are visible and populated.
  const hidden = new Set([3, 5, 7, 9, 11, 13, 14, 15, 16, 17, 18]);
  sheet.columns = [6, 36, 24, 10, 10, 14, 12, 14, 12, 11, 12, 11, 12, 10, 10, 10, 70, 23, 36]
    .map((width, i) => ({ width, hidden: hidden.has(i + 1) }));
  const units = [...new Set(audits.map(a => a.department?.split(' - ')[0]).filter(Boolean))];
  fullWidth(sheet, 'Đơn vị: ' + units.join(', '), 22, true);
  fullWidth(sheet, 'BIÊN BẢN KIỂM KÊ THIẾT BỊ VĂN PHÒNG', 35, true, true).getCell(1).font = { ...normalFont, size: 13, bold: true };
  const signedDate = audits.length === 1 ? ' · Ngày chốt: ' + formatStoredDate(audits[0].completedDate) : '';
  fullWidth(sheet, 'Kỳ kiểm kê: ' + audits[0].period + signedDate, 19);
  fullWidth(sheet, 'Ban kiểm kê gồm:', 18);
  const inspectors = [...new Set(audits.flatMap(inventoryClInspectorNames))];
  for (const name of inspectors) fullWidth(sheet, name, 17);
  fullWidth(sheet, 'Đã kiểm kê những tài sản dưới đây:', 20);
  for (const audit of audits) {
    if (audits.length > 1) {
      fullWidth(sheet, [audit.title, 'Biên bản ' + audit._id, 'Ngày chốt ' + formatStoredDate(audit.completedDate)].join(' · '), 25, true);
      const people = inventoryClInspectorNames(audit);
      for (const name of people) fullWidth(sheet, 'Người kiểm kê: ' + name, 20);
    }
    const sections = groupBy(inventoryClRows(audit), row => row.department);
    if (!sections.size) sections.set(audit.department ?? '', []);
    for (const [department, rows] of sections) {
      fullWidth(sheet, 'Kiểm kê bộ phận: ' + department, 30, true);
      tableHeader(sheet);
      tableBody(sheet, rows);
    }
  }
  const signatures = fullWidth(sheet, 'Các thành phần tham gia cùng ký', 65, true, true);
  signatures.getCell(1).alignment = { horizontal: 'center', vertical: 'top' };
  sheet.pageSetup.printArea = 'A1:S' + sheet.rowCount;
  if (audits.some(audit => audit.fieldWorkflow)) {
    const appendix = workbook.addWorksheet('Đối chiếu hiện trường');
    appendix.columns = [
      ['Biên bản', 28], ['Bộ phận', 28], ['Thiết bị', 32], ['Mã hoặc tem', 25], ['Nơi kiểm', 32],
      ['Kết quả', 28], ['Căn cứ và kết luận', 55], ['Người ghi', 27], ['Ngày kiểm', 20],
    ].map(([header, width]) => ({ header: String(header), width: Number(width) }));
    for (const report of audits) {
      for (const group of report.productGroups ?? []) {
        for (const row of group.locationCounts ?? []) {
          appendix.addRow([report._id, group.department, group.name, '', row.location, 'Thực đếm ' + row.actualQuantity,
            row.note, row.checkedByName || row.checkedBy, formatStoredDate(row.checkedAt)]);
        }
      }
      for (const visit of report.roomVisits ?? []) {
        appendix.addRow([report._id, report.department, '', '', visit.location, 'Đã kiểm hết phòng', '', visit.checkedBy, formatStoredDate(visit.checkedAt)]);
      }
      for (const item of report.items.filter(row => row.identificationMethod)) {
        appendix.addRow([report._id, item.department, item.equipmentName, item.equipmentCode, item.observedLocation,
          item.presence === 'found' ? 'Đã thấy' : 'Không tìm thấy', [item.identityEvidence, item.note].filter(Boolean).join(' · '),
          item.checkedByName || item.checkedBy, formatStoredDate(item.checkedAt)]);
      }
      for (const row of report.fieldObservations ?? []) {
        appendix.addRow([report._id, report.department, row.equipmentName, row.tag, row.location,
          ({ pending: 'Chờ đối chiếu', matched: 'Đã ghép mã', extra: 'Đã xác nhận ngoài sổ', excluded: 'Đã giải trình' })[row.status],
          [row.evidence, row.tagCorrection && 'Đính chính tem ' + row.tagCorrection.observedTag + ' → ' + row.tagCorrection.verifiedCode
            + ' · ' + row.tagCorrection.evidence + ' · ' + row.tagCorrection.verifiedBy, row.resolutionNote, row.targetCode, row.targetReport].filter(Boolean).join(' · '),
          row.checkedByName || row.checkedBy, formatStoredDate(row.checkedAt)]);
      }
    }
    appendix.getRow(1).font = { bold: true };
    appendix.views = [{ state: 'frozen', ySplit: 1 }];
  }
  return workbook;
}
