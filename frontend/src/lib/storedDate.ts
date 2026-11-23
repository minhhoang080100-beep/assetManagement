export interface StoredDateParts {
  day: number;
  month: number;
  year: number;
}

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const VIETNAM_TIME_ZONE = 'Asia/Ho_Chi_Minh';
const vietnamDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: VIETNAM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function isValidDateOnly(year: number, month: number, day: number): boolean {
  const candidate = new Date(Date.UTC(year, month - 1, day));
  return candidate.getUTCFullYear() === year
    && candidate.getUTCMonth() === month - 1
    && candidate.getUTCDate() === day;
}

function getVietnamDateParts(date: Date): StoredDateParts | null {
  if (Number.isNaN(date.getTime())) return null;
  const values = Object.fromEntries(
    vietnamDateFormatter
      .formatToParts(date)
      .filter((part) => ['year', 'month', 'day'].includes(part.type))
      .map((part) => [part.type, Number(part.value)]),
  ) as Record<'year' | 'month' | 'day', number>;
  if (!values.year || !values.month || !values.day) return null;
  return { year: values.year, month: values.month, day: values.day };
}

/** Return a date-input value for the Vietnam business day, never the UTC day. */
export function formatVietnamDateInput(value: Date = new Date()): string {
  const parts = getVietnamDateParts(value);
  if (!parts) throw new Error('Không thể tạo ngày nghiệp vụ từ giá trị không hợp lệ.');
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

/**
 * Parse a date already stored on a business record.
 *
 * Date-only values are parsed without a timezone conversion so that a saved
 * calendar day cannot move backwards when the document is printed elsewhere.
 */
export function getStoredDateParts(value?: string | null): StoredDateParts | null {
  const normalized = value?.trim();
  if (!normalized) return null;

  const dateOnlyMatch = normalized.match(DATE_ONLY_PATTERN);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);

    if (!isValidDateOnly(year, month, day)) return null;
    return { day, month, year };
  }

  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return null;

  return getVietnamDateParts(parsed);
}

export function formatStoredDate(
  value?: string | null,
  fallback = '...../...../........',
): string {
  const parts = getStoredDateParts(value);
  if (!parts) return fallback;

  return [parts.day, parts.month, parts.year]
    .map((part, index) => index < 2 ? String(part).padStart(2, '0') : String(part))
    .join('/');
}

export function formatVietnameseDocumentDate(value?: string | null): string {
  const parts = getStoredDateParts(value);
  if (!parts) return 'ngày ..... tháng ..... năm ........';

  return `ngày ${parts.day} tháng ${parts.month} năm ${parts.year}`;
}
