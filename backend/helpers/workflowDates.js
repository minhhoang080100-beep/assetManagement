function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UTC_MIDNIGHT_PATTERN = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.000)?Z$/;
const ICT_OFFSET_MS = 7 * 3600000;
const DAY_MS = 86400000;

function parseBusinessDate(value, endOfDay = false) {
  if (typeof value === 'string') {
    const dateOnly = DATE_ONLY_PATTERN.test(value)
      ? value
      : value.match(UTC_MIDNIGHT_PATTERN)?.[1];
    if (dateOnly) {
      const calendarCheck = new Date(dateOnly + 'T00:00:00Z');
      if (Number.isNaN(calendarCheck.getTime()) || calendarCheck.toISOString().slice(0, 10) !== dateOnly) {
        return new Date(NaN);
      }
      const time = endOfDay ? '23:59:59.999' : '00:00:00.000';
      return new Date(`${dateOnly}T${time}+07:00`);
    }
  }
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

// Forms record business dates. A server approval in the afternoon and a paper
// record dated the same day refer to the same Vietnamese calendar day.
export function assertBusinessDayOrder(later, earlier, message, minimumDays = 0) {
  if (earlier == null) return;
  const dayNumber = (value) => Math.floor((parseBusinessDate(value).getTime() + ICT_OFFSET_MS) / DAY_MS);
  const daysApart = dayNumber(later) - dayNumber(earlier);
  if (!Number.isFinite(daysApart) || daysApart < minimumDays) throw badRequest(message);
}

export function getIctYear(value = new Date()) {
  return new Date(value.getTime() + ICT_OFFSET_MS).getUTCFullYear();
}

export function parseNonFutureWorkflowDate(value, label, now = new Date()) {
  const date = parseBusinessDate(value);
  if (Number.isNaN(date.getTime())) {
    throw badRequest(`${label} không hợp lệ.`);
  }
  if (date.getTime() > now.getTime()) {
    throw badRequest(`${label} không được ở tương lai.`);
  }
  return date;
}

export function parseWarrantyDate(value, handoverDate, warrantyMonths = 0) {
  const warrantyUntil = value
    ? parseBusinessDate(value, true)
    : new Date(new Date(handoverDate).setMonth(handoverDate.getMonth() + Number(warrantyMonths || 0)));
  if (Number.isNaN(warrantyUntil.getTime())) {
    throw badRequest('Ngày hết hạn bảo hành không hợp lệ.');
  }
  if (warrantyUntil.getTime() < handoverDate.getTime()) {
    throw badRequest('Ngày hết hạn bảo hành không được trước ngày bàn giao.');
  }
  return warrantyUntil;
}

export function isWithinCompletionSla(completedDate, historyUpdatedAt, slaMs) {
  const elapsed = historyUpdatedAt.getTime() - completedDate.getTime();
  return elapsed >= 0 && elapsed <= slaMs;
}
