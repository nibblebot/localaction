// Calendar-day helpers for view filters and date groups (contract §1 "Dates", §9). A day is a
// `YYYY-MM-DD` string; arithmetic runs on a proleptic-Gregorian day count, never on clock time, so it
// cannot drift across DST changes or time zones.

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const OFFSET_RE = /^today([+-])(\d{1,5})$/;

/** English weekday names indexed by ISO weekday: 0 = Monday … 6 = Sunday. */
export const WEEKDAY_NAMES: readonly string[] = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

/** The viewer's local calendar day at `now`, as `YYYY-MM-DD`. Pass this as `ViewContext.today`. */
export function localDay(now: Date): string {
  return formatDay(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** True when `value` is a `YYYY-MM-DD` string naming a real calendar day. */
export function isValidDay(value: string): boolean {
  return dayNumber(value) !== null;
}

/**
 * `day` moved by `n` calendar days (negative `n` goes back).
 *
 * @throws RangeError when `day` is not a real `YYYY-MM-DD` day, `n` is not an integer, or the result
 * leaves years 0000–9999.
 */
export function addDays(day: string, n: number): string {
  if (!Number.isInteger(n)) throw new RangeError(`not a whole number of days: ${n}`);
  const result = dayString(requireDay(day) + n);
  if (result === null) throw new RangeError(`${day} + ${n} days is out of range`);
  return result;
}

/**
 * ISO weekday of `day`: 0 = Monday … 6 = Sunday.
 *
 * @throws RangeError when `day` is not a real `YYYY-MM-DD` day.
 */
export function isoWeekday(day: string): number {
  return weekdayOf(requireDay(day));
}

/**
 * Monday of the ISO week containing `day`.
 *
 * @throws RangeError when `day` is not a real `YYYY-MM-DD` day or the result is out of range.
 */
export function weekStart(day: string): string {
  return addDays(day, -isoWeekday(day));
}

/**
 * Sunday of the ISO week containing `day`.
 *
 * @throws RangeError when `day` is not a real `YYYY-MM-DD` day or the result is out of range.
 */
export function weekEnd(day: string): string {
  return addDays(day, 6 - isoWeekday(day));
}

/**
 * True when `value` is a date expression a view filter accepts: a real `YYYY-MM-DD` day, `today`,
 * `today+N`, `today-N` (N is 1–5 digits), `week_start`, or `week_end`.
 */
export function isDateExpr(value: string): boolean {
  return (
    value === 'today' ||
    value === 'week_start' ||
    value === 'week_end' ||
    OFFSET_RE.test(value) ||
    isValidDay(value)
  );
}

/**
 * Resolves a date expression against the viewer's `today`. Returns null when `expr` is not a date
 * expression (see {@link isDateExpr}) or resolves outside years 0000–9999.
 *
 * @throws RangeError when `today` is not a real `YYYY-MM-DD` day.
 */
export function resolveDateExpr(expr: string, today: string): string | null {
  const base = requireDay(today);
  switch (expr) {
    case 'today':
      return today;
    case 'week_start':
      return dayString(base - weekdayOf(base));
    case 'week_end':
      return dayString(base + 6 - weekdayOf(base));
  }
  const offset = OFFSET_RE.exec(expr);
  if (offset) {
    const n = Number(offset[2]);
    return dayString(offset[1] === '-' ? base - n : base + n);
  }
  return isValidDay(expr) ? expr : null;
}

function requireDay(day: string): number {
  const n = dayNumber(day);
  if (n === null) throw new RangeError(`not a calendar day: ${JSON.stringify(day)}`);
  return n;
}

/** Days since 1970-01-01 for a real `YYYY-MM-DD` day, else null. */
function dayNumber(value: string): number | null {
  const match = DAY_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return daysFromCivil(year, month, day);
}

/** `YYYY-MM-DD` for a day count, or null outside years 0000–9999. */
function dayString(n: number): string | null {
  const [year, month, day] = civilFromDays(n);
  return year < 0 || year > 9999 ? null : formatDay(year, month, day);
}

function weekdayOf(n: number): number {
  // 1970-01-01 was a Thursday (ISO weekday 3).
  return (((n + 3) % 7) + 7) % 7;
}

function formatDay(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

// Howard Hinnant's days_from_civil / civil_from_days: exact integer conversion between proleptic
// Gregorian dates and a day count, valid far beyond the 0000–9999 range used here.
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month > 2 ? month - 3 : month + 9) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(n: number): [number, number, number] {
  const z = n + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (month <= 2 ? 1 : 0), month, day];
}
