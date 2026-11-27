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
