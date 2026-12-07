import type { InventoryAudit } from './types';
import { formatStoredDate } from './storedDate';

export function inventoryRecorder(row: { checkedBy?: string; checkedByName?: string }): string {
  if (row.checkedBy && row.checkedByName) return `${row.checkedByName} (${row.checkedBy})`;
  return row.checkedBy || row.checkedByName || '';
}

export function inventoryInspectorNames(audit: InventoryAudit): string[] {
  const names = new Set<string>();
  for (const row of [...audit.items, ...(audit.extras ?? [])]) {
    const name = row.inspectorName?.trim().normalize('NFC');
    if (name) names.add(name);
  }
  return [...names];
}

export function inventoryReport(audit: InventoryAudit) {
  const closed = audit.status === 'Hoàn tất';
  const legacy = closed && audit.inventoryVersion !== 2
    && audit.items.some(item => !item.presence || item.presence === 'unchecked');
  const kind = closed ? 'Biên bản kết quả kiểm kê' : 'Phiếu kiểm kê đang thực hiện';
  const rows = audit.items.map(item => {
    const historical = legacy && (!item.presence || item.presence === 'unchecked');
    const found = item.presence === 'found';
    const missing = item.presence === 'missing';
    return {
      code: item.equipmentCode, name: item.equipmentName, department: item.department,
      result: historical ? 'Kết quả lưu trước đây' : found ? 'Đã thấy' : missing ? 'Không tìm thấy' : 'Chưa kiểm',
      book: item.bookStatus ?? '', bookCondition: item.bookCondition ?? null,
      actual: found || historical ? item.actualStatus ?? '' : '',
      condition: found || historical ? item.condition ?? null : null,
      recommendation: found || historical ? item.recommendation ?? '' : '',
      note: item.note ?? '', exception: item.reconciliationNote ?? '',
      inspector: item.inspectorName ?? '',
      by: inventoryRecorder(item), date: formatStoredDate(item.checkedAt, ''),
    };
  });
  for (const extra of audit.extras ?? []) {
    rows.push({
      code: extra.equipmentCode ?? '', name: extra.equipmentName, department: audit.department ?? '',
      result: 'Ngoài sổ', book: '', bookCondition: null, actual: '', condition: null,
      recommendation: '', note: extra.note, exception: '', inspector: extra.inspectorName ?? '', by: inventoryRecorder(extra),
      date: formatStoredDate(extra.checkedAt, ''),
    });
  }
  const count = (presence: string) => audit.items.filter(item => item.presence === presence).length;
  const found = count('found'), missing = count('missing'), extras = audit.extras?.length ?? 0;
  const summary = legacy
    ? `Hồ sơ cũ · ${audit.items.length} tài sản trong sổ`
    : `Trong sổ: ${audit.items.length} · Đã thấy: ${found} · Không tìm thấy: ${missing} · Chưa kiểm: ${audit.items.length - found - missing} · Ngoài sổ: ${extras}`;
  return { kind, summary, rows, closed, inspectors: inventoryInspectorNames(audit) };
}

export const inventoryReportFilename = (audit: InventoryAudit) =>
  `Kiem_ke_${(audit.period || '').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 35)}_${audit._id.replace(/[^a-zA-Z0-9_-]/g, '_')}_v${audit.revision ?? 0}`;

export async function inventoryWorkbook(audit: InventoryAudit) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const { kind, rows, summary, inspectors } = inventoryReport(audit);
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
  sheet.columns = [
    ['Mã hoặc nhãn tài sản', 'code', 26], ['Tên tài sản', 'name', 40], ['Đơn vị', 'department', 40],
    ['Kết quả kiểm đếm', 'result', 24], ['Tình trạng theo sổ', 'book', 23],
    ['Phẩm chất theo sổ (%)', 'bookCondition', 23], ['Tình trạng thực tế', 'actual', 23],
    ['Phẩm chất thực tế (%)', 'condition', 23], ['Đề xuất', 'recommendation', 19],
    ['Ghi chú', 'note', 42], ['Chênh lệch cần xử lý', 'exception', 42],
    ['Người nhập kết quả', 'by', 25], ['Ngày ghi nhận', 'date', 18], ['Họ tên người kiểm kê', 'inspector', 28],
  ].map(([header, key, width]) => ({ header: String(header), key: String(key), width: Number(width) }));
  sheet.addRows(rows);
  sheet.autoFilter = 'A1:N1';
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14534E' } };
  sheet.eachRow(row => { row.alignment = { vertical: 'top', wrapText: true }; });
  return workbook;
}
