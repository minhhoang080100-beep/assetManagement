import type { Cell, Workbook } from 'exceljs';

export type ExcelRow = Record<string, string | number | boolean | Date | null>;

export async function writeWorkbook(
  sheetName: string,
  rows: ExcelRow[],
  filename: string,
  columnWidths: number[] = [],
  headers = Object.keys(rows[0] || {}),
): Promise<void> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet(sheetName);

  worksheet.columns = headers.map((header, index) => ({
    header,
    key: header,
    width: columnWidths[index] || Math.max(15, header.length + 4),
  }));
  rows.forEach((row) => worksheet.addRow(row));

  await downloadWorkbook(workbook, filename);
}

export async function downloadWorkbook(workbook: Workbook, filename: string) {
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function readWorkbookCell(cell: Cell, where: string): string | number | null {
  let value = cell.value;
  if (value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value)) {
    // The result accessor preserves cached zero in a formula cell.
    value = cell.result;
    if (value == null) throw new Error(`${where} có công thức chưa có kết quả. Hãy tính lại và lưu file trong Excel.`);
  }
  if (value == null) return null;
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'object') {
    if ('richText' in value) return value.richText.map(part => part.text).join('').trim() || null;
    if ('text' in value && typeof value.text === 'string') return value.text.trim() || null;
  }
  throw new Error(`${where} chứa giá trị lỗi hoặc không đọc được. Hãy kiểm tra ô trong Excel.`);
}
