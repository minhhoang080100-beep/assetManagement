export const PROCUREMENT_TYPES = ['Định kỳ', 'Đột xuất'] as const;

export type ProcurementType = (typeof PROCUREMENT_TYPES)[number];

export function normalizeProcurementYear(value?: number | string): number {
  const year = Number(value) || new Date().getFullYear();
  return Math.min(Math.max(Math.trunc(year), 2020), 2100);
}

export function getAnnualProcurementDeadlines(yearValue?: number | string) {
  const year = normalizeProcurementYear(yearValue);
  // “Trước ngày” ends at 23:59:59.999 ICT on the preceding day.
  return {
    noticeDeadline: new Date(Date.UTC(year, 0, 14, 16, 59, 59, 999)),
    requestDeadline: new Date(Date.UTC(year, 0, 29, 16, 59, 59, 999)),
    planDeadline: new Date(Date.UTC(year, 2, 0, 16, 59, 59, 999)),
  };
}

export function isAnnualProcurement(type?: string): boolean {
  return type === 'Định kỳ';
}
