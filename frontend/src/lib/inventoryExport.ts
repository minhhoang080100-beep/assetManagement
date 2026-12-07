import type { Workbook } from 'exceljs';
import { assertPageSession } from './pageSession';
import type { InventoryAudit } from './types';

export const inventoryPeriodKey = (value: string) => value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi');

export function reportDepartments(audit: InventoryAudit) {
  return [...new Set([audit.department, ...audit.items.map(item => item.department)]
    .map(name => name?.trim()).filter((name): name is string => Boolean(name)))];
}

export function clExportFilename(reports: InventoryAudit[]) {
  const scope = reports.length === 1 ? reports[0].department || reports[0].title : 'Nhiều bộ phận';
  return ['Kiểm kê', reports[0].period, scope, 'CL'].map(part =>
    part.replace(/[^\p{L}\p{M}\p{N} ._-]+/gu, '-').trim().slice(0, 65)).join(' - ') + '.xlsx';
}

export async function downloadInventoryWorkbook(workbook: Workbook, filename: string) {
  const buffer = await workbook.xlsx.writeBuffer();
  assertPageSession();
  const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
