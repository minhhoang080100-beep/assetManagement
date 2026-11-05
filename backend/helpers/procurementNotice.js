export function getEffectiveNoticeDeadline(notice, type) {
  if (!notice) return null;
  if (type === 'REQUEST') {
    return new Date(notice.requestExtension?.deadline || notice.requestDeadline);
  }
  if (type === 'PLAN') {
    return new Date(notice.planExtension?.deadline || notice.planDeadline);
  }
  throw new Error(`Loại thời hạn không hợp lệ: ${type}`);
}

export function isPastDeadline(nowValue, deadlineValue) {
  return new Date(nowValue).getTime() > new Date(deadlineValue).getTime();
}

export function addRetentionYears(dateValue, years = 10) {
  const result = new Date(dateValue);
  result.setFullYear(result.getFullYear() + years);
  return result;
}
