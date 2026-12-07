import type { InventoryAudit, InventoryItem, InventoryProductGroup } from './types';
import { formatStoredDate } from './storedDate';
import { inventoryQuantityCoverage, inventoryQuantityLinks, inventoryQuantityTotals, quantityLineStatus } from './inventoryQuantityReport';

export function inventoryRecorder(row: { checkedBy?: string; checkedByName?: string }): string {
  if (row.checkedBy && row.checkedByName) return `${row.checkedByName} (${row.checkedBy})`;
  return row.checkedBy || row.checkedByName || '';
}

function productGroupsByCode(audit: InventoryAudit) {
  return new Map((audit.productGroups ?? []).flatMap(group => group.equipmentCodes.map(code => [code, group] as const)));
}

export function inventoryItemResult(item: InventoryItem, legacyClosed: boolean, groupCounted: boolean) {
  if (item.presence === 'found' || item.presence === 'missing') return item.presence;
  if (groupCounted) return 'group';
  return legacyClosed ? 'historical' : 'unchecked';
}

export function hasLegacyInventoryResults(audit: InventoryAudit, byCode = productGroupsByCode(audit)) {
  return audit.status === 'Hoàn tất' && audit.inventoryVersion !== 2 && audit.items.some(item =>
    inventoryItemResult(item, true, Boolean(byCode.get(item.equipmentCode)?.count)) === 'historical');
}

export function inventoryInspectorNames(audit: InventoryAudit, byCode = productGroupsByCode(audit)): string[] {
  const names = new Set<string>();
  const items = audit.items.filter(item => inventoryItemResult(item, false, Boolean(byCode.get(item.equipmentCode)?.count)) !== 'group');
  for (const row of [...items, ...(audit.extras ?? []), ...(audit.quantityLines ?? [])]) {
    const name = row.inspectorName?.trim().normalize('NFC');
    if (name) names.add(name);
  }
  for (const group of audit.productGroups ?? []) {
    const name = group.count?.inspectorName?.trim().normalize('NFC');
    if (name) names.add(name);
  }
  return [...names];
}

interface PhysicalRow {
  code: string; name: string; department: string; result: string;
  book: string; bookCondition: number | null; actual: string; condition: number | null;
  recommendation: string; note: string; exception: string; inspector: string;
  ledger: string; by: string; date: string;
  specs?: string; catalogQuantity?: number; verifiedQuantity?: number | null;
}

function productReportRow(group: InventoryProductGroup, members: PhysicalRow[], legacy: boolean): PhysicalRow {
  const count = group.count;
  const checked = group.individualFound + group.individualMissing;
  const size = members.length;
  const quantity = count?.actualQuantity ?? (checked === size ? group.individualFound : null);
  const complete = Boolean(count) || checked === size;
  const delta = complete && quantity != null ? quantity - size : null;
  const names = [...new Set(members.map(row => row.inspector).filter(Boolean))];
  const first = members[0];
  const sameBook = members.every(row => row.book === first.book && row.bookCondition === first.bookCondition);
  return {
    code: '', name: group.name, department: group.department, specs: group.specs,
    result: count ? 'Đã đếm theo nhóm' : complete ? 'Đã kiểm từng mã' : checked ? 'Đang kiểm từng mã'
      : legacy ? 'Kết quả lưu trước đây' : 'Chưa kiểm',
    catalogQuantity: size, verifiedQuantity: quantity,
    book: sameBook ? first.book : 'Nhiều mức theo mã', bookCondition: sameBook ? first.bookCondition : null,
    actual: '', condition: null, recommendation: '',
    ledger: group.ledgerReference ?? '', inspector: count ? (count.inspectorName ?? '') : names.join(', '),
    by: count ? inventoryRecorder(count) : '', date: formatStoredDate(count?.checkedAt, ''),
    note: count?.note ?? '', exception: delta ? (delta < 0 ? 'Thiếu ' : 'Thừa ') + Math.abs(delta) + ' so với danh mục' : '',
  };
}

export function inventoryReport(audit: InventoryAudit) {
  const closed = audit.status === 'Hoàn tất';
  const kind = closed ? 'Biên bản kết quả kiểm kê' : 'Phiếu kiểm kê đang thực hiện';
  const links = inventoryQuantityLinks(audit);
  const groups = audit.productGroups ?? [];
  const byCode = productGroupsByCode(audit);
  const legacy = hasLegacyInventoryResults(audit, byCode);
  const itemRows: PhysicalRow[] = audit.items.map(item => {
    const result = inventoryItemResult(item, legacy, Boolean(byCode.get(item.equipmentCode)?.count));
    const historical = result === 'historical';
    const found = result === 'found';
    const missing = result === 'missing';
    const groupOnly = result === 'group';
    return {
      code: item.equipmentCode, name: item.equipmentName, department: item.department, specs: item.specs,
      result: historical ? 'Kết quả lưu trước đây' : found ? 'Đã thấy' : missing ? 'Không tìm thấy'
        : groupOnly ? 'Đã đếm theo nhóm' : 'Chưa kiểm',
      catalogQuantity: 1, verifiedQuantity: found ? 1 : missing ? 0 : null,
      book: item.bookStatus ?? '', bookCondition: item.bookCondition ?? null,
      actual: found || historical ? item.actualStatus ?? '' : '',
      condition: found || historical ? item.condition ?? null : null,
      recommendation: found || historical ? item.recommendation ?? '' : '',
      note: groupOnly ? '' : item.note ?? '', exception: groupOnly ? '' : item.reconciliationNote ?? '',
      inspector: groupOnly ? '' : item.inspectorName ?? '',
      ledger: links.items.get(item.equipmentCode) ?? '',
      by: groupOnly ? '' : inventoryRecorder(item), date: groupOnly ? '' : formatStoredDate(item.checkedAt, ''),
    };
  });
  const detailsByCode = new Map(itemRows.map(row => [row.code, row]));
  const rows: PhysicalRow[] = [];
  const seen = new Set<string>();
  for (const row of itemRows) {
    const group = byCode.get(row.code);
    if (!group) { rows.push(row); continue; }
    if (seen.has(group.key)) continue;
    seen.add(group.key);
    const members = group.equipmentCodes.map(code => detailsByCode.get(code)).filter((member): member is PhysicalRow => !!member);
    rows.push(productReportRow(group, members, legacy));
  }
  for (const extra of audit.extras ?? []) {
    rows.push({
      code: extra.equipmentCode ?? '', name: extra.equipmentName, department: audit.department ?? '',
      result: 'Ngoài sổ', book: '', bookCondition: null, actual: '', condition: null,
      recommendation: '', note: extra.note, exception: '', inspector: extra.inspectorName ?? '', by: inventoryRecorder(extra),
      date: formatStoredDate(extra.checkedAt, ''), ledger: links.extras.get(extra._id) ?? '',
      verifiedQuantity: 1,
    });
  }
  const count = (presence: string) => audit.items.filter(item => item.presence === presence).length;
  const found = count('found'), missing = count('missing'), extras = audit.extras?.length ?? 0;
  const countedGroups = groups.filter(group => group.count);
  const covered = audit.items.filter(item => byCode.get(item.equipmentCode)?.count
    && item.presence !== 'found' && item.presence !== 'missing').length;
  const groupSummary = countedGroups.length ? ` · Đã đếm theo nhóm: ${countedGroups.length} nhóm (${covered} mã chưa kiểm riêng)` : '';
  const summary = legacy
    ? `Hồ sơ cũ · ${audit.items.length} mã tài sản trong danh mục` + groupSummary
    : `Mã tài sản trong danh mục: ${audit.items.length} · Đã thấy: ${found} · Không tìm thấy: ${missing}`
      + groupSummary
      + ` · Chưa kiểm: ${audit.items.length - found - missing - covered} · Ngoài sổ: ${extras}`;
  const observedGroupedItems = itemRows.filter(row => byCode.has(row.code) &&
    (row.verifiedQuantity != null || row.result === 'Kết quả lưu trước đây'));
  return { kind, summary, rows, itemRows, observedGroupedItems, grouped: groups.length > 0, closed, inspectors: inventoryInspectorNames(audit, byCode) };
}

export const inventoryReportFilename = (audit: InventoryAudit) =>
  `Kiem_ke_${(audit.period || '').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 35)}_${audit._id.replace(/[^a-zA-Z0-9_-]/g, '_')}_v${audit.revision ?? 0}`;

export async function inventoryWorkbook(audit: InventoryAudit) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const lines = audit.quantityLines ?? [];
  const { kind, rows, itemRows, grouped, summary, inspectors } = inventoryReport(audit);
  const info = workbook.addWorksheet('Thông tin');
  info.columns = [{ width: 24 }, { width: 92 }];
  info.addRows([
    ['Biểu mẫu', kind], ['Tên biên bản', audit.title], ['Mã biên bản', audit._id],
    ['Phiên bản', audit.revision ?? 0], ['Kỳ kiểm kê', audit.period], ['Đơn vị', audit.department ?? ''],
    ['Trạng thái', audit.status], ['Ngày lập', formatStoredDate(audit.createdAt, '')],
    ['Người lập', audit.createdBy ?? ''], ['Ngày chốt', formatStoredDate(audit.completedDate, '')],
    ['Người chốt', audit.completedBy ?? ''], ['Tổng hợp', summary],
  ]);
  if (inspectors.length) {
    for (const name of inspectors) info.addRow(['Họ tên người kiểm kê', name]);
  } else {
    info.addRow(['Họ tên người kiểm kê', 'Chưa ghi nhận']);
  }
  info.getColumn(1).font = { bold: true };
  const sheet = workbook.addWorksheet('Kết quả', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
  const detailColumns = [
    ['Mã hoặc nhãn tài sản', 'code', 26], ['Tên tài sản', 'name', 40], ['Đơn vị', 'department', 40],
    ['Kết quả kiểm đếm', 'result', 24], ['Tình trạng theo sổ', 'book', 23],
    ['Phẩm chất theo sổ (%)', 'bookCondition', 23], ['Tình trạng thực tế', 'actual', 23],
    ['Phẩm chất thực tế (%)', 'condition', 23], ['Đề xuất', 'recommendation', 19],
    ['Ghi chú', 'note', 42], ['Chênh lệch cần xử lý', 'exception', 42],
    ['Người nhập kết quả', 'by', 25], ['Ngày ghi nhận', 'date', 18], ['Họ tên người kiểm kê', 'inspector', 28],
    ...(lines.length ? [['Dòng sổ kế toán', 'ledger', 25]] : []),
  ].map(([header, key, width]) => ({ header: String(header), key: String(key), width: Number(width) }));
  sheet.columns = [...detailColumns, ...(grouped ? [
    { header: 'Số lượng trong danh mục', key: 'catalogQuantity', width: 23 },
    { header: 'Số lượng thực kiểm', key: 'verifiedQuantity', width: 23 },
    { header: 'Quy cách', key: 'specs', width: 38 },
  ] : [])];
  sheet.addRows(rows);
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } };
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14534E' } };
  sheet.eachRow(row => { row.alignment = { vertical: 'top', wrapText: true }; });
  if (grouped) {
    const details = workbook.addWorksheet('Chi tiết theo mã', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
    details.columns = [...detailColumns, { header: 'Quy cách', key: 'specs', width: 38 }];
    details.addRows(itemRows);
    details.getRow(1).font = sheet.getRow(1).font;
    details.getRow(1).fill = sheet.getRow(1).fill;
    details.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: details.columnCount } };
    details.eachRow(row => { row.alignment = { vertical: 'top', wrapText: true }; });
  }
  if (lines.length) {
    const quantity = workbook.addWorksheet('Đối chiếu số lượng', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
    const headers = ['Dòng sổ kế toán', 'Tên tài sản', 'ĐVT', 'Số lượng theo sổ kế toán', 'Số lượng thực kiểm',
      'Thừa', 'Thiếu', 'Trạng thái', 'Cách kiểm', 'Họ tên người kiểm kê', 'Người nhập kết quả', 'Ngày ghi nhận', 'Ghi chú'];
    const widths = [23, 42, 16, 26, 24, 13, 13, 33, 16, 28, 30, 20, 45];
    quantity.columns = widths.map(width => ({ width }));
    quantity.addRow(headers);
    for (const line of lines) quantity.addRow([line.reference, line.name, line.unit, line.bookQuantity, line.actualQuantity,
      line.confirmed ? line.surplus : null, line.confirmed ? line.shortage : null, quantityLineStatus(line),
      line.mode === 'coded' ? 'Theo mã' : 'Theo lô', line.inspectorName, inventoryRecorder(line), formatStoredDate(line.checkedAt, ''), line.note]);
    quantity.autoFilter = { from: 'A1', to: 'M' + quantity.rowCount };
    quantity.addRow([]);
    const totalsHeader = quantity.addRow(['Tổng theo đơn vị tính', 'Dòng đã xác nhận / tổng số dòng', '', ...headers.slice(3, 7)]);
    for (const group of inventoryQuantityTotals(lines)) quantity.addRow([group.unit, group.completed + '/' + group.lines, '',
      group.book, group.actual, group.surplus, group.shortage]);
    quantity.eachRow(row => { row.alignment = { vertical: 'top', wrapText: true }; });
    for (const row of [quantity.getRow(1), totalsHeader]) {
      row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14534E' } };
    }
    const coverage = inventoryQuantityCoverage(audit);
    info.addRows([
      ['Dòng sổ đã xác nhận', lines.filter(line => line.confirmed).length + '/' + lines.length],
      ['Mã tài sản chưa gắn dòng sổ', coverage.unlinkedItems], ['Dòng ngoài sổ chưa gắn', coverage.unlinkedExtras],
      ['Cách đọc số lượng', 'Ô trống là chưa đủ dữ liệu. Thực kiểm của dòng đang kiểm là số tạm. Tổng thực kiểm theo ĐVT chỉ hiện khi các dòng đã xác nhận. Thừa và thiếu được cộng riêng theo dòng.'],
    ]);
  }
  return workbook;
}
