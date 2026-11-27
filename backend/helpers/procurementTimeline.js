export const PROCUREMENT_TYPES = ['Định kỳ', 'Đột xuất'];

export function normalizeProcurementYear(value) {
  const year = Number(value) || new Date().getFullYear();
  return Math.min(Math.max(Math.trunc(year), 2020), 2100);
}

export function getAnnualProcurementDeadlines(yearValue) {
  const year = normalizeProcurementYear(yearValue);
  // QT.HCTH.05 is operated in Vietnam time (UTC+07, no DST). Store the
  // exact UTC instants so server timezone cannot shift a deadline by 7 hours.
  // “Trước ngày” ends at 23:59:59.999 ICT on the preceding day.
  return {
    noticeDeadline: new Date(Date.UTC(year, 0, 14, 16, 59, 59, 999)),
    requestDeadline: new Date(Date.UTC(year, 0, 29, 16, 59, 59, 999)),
    planDeadline: new Date(Date.UTC(year, 2, 0, 16, 59, 59, 999)),
  };
}

export function isAnnualProcurement(type) {
  return type === 'Định kỳ';
}
