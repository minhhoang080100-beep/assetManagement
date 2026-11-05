function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UTC_MIDNIGHT_PATTERN = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.000)?Z$/;

function parseBusinessDate(value, endOfDay = false) {
  if (typeof value === 'string') {
    const dateOnly = DATE_ONLY_PATTERN.test(value)
      ? value
      : value.match(UTC_MIDNIGHT_PATTERN)?.[1];
    if (dateOnly) {
      const time = endOfDay ? '23:59:59.999' : '00:00:00.000';
      return new Date(`${dateOnly}T${time}+07:00`);
    }
  }
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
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
