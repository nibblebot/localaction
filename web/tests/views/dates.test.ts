import { describe, expect, test } from 'bun:test';
import {
  addDays,
  isDateExpr,
  isoWeekday,
  isValidDay,
  localDay,
  resolveDateExpr,
  weekEnd,
  weekStart,
} from '../../src/views/index.ts';

/** Runs `fn` with the process time zone set to `zone`, restoring bun test's UTC default after. */
function inZone(zone: string, fn: () => void): void {
  const saved = process.env.TZ;
  process.env.TZ = zone;
  try {
    fn();
  } finally {
    process.env.TZ = saved ?? 'Etc/UTC';
  }
}

describe('localDay', () => {
  test('reads the local calendar day, not the UTC one', () => {
    inZone('Pacific/Auckland', () => {
      // 00:30 on 6 December in Auckland is still 5 December in UTC.
      expect(localDay(new Date('2026-12-05T11:30:00.000Z'))).toBe('2026-12-06');
    });
    inZone('America/Los_Angeles', () => {
      // 23:30 on 6 December in Los Angeles is already 7 December in UTC.
      expect(localDay(new Date('2026-12-07T07:30:00.000Z'))).toBe('2026-12-06');
    });
  });

  test('pads years, months, and days', () => {
    expect(localDay(new Date(2027, 0, 5, 12))).toBe('2027-01-05');
  });
});

describe('isValidDay', () => {
  test('accepts real days only', () => {
    expect(isValidDay('2028-02-29')).toBe(true);
    expect(isValidDay('2026-02-29')).toBe(false);
    expect(isValidDay('2000-02-29')).toBe(true);
    expect(isValidDay('1900-02-29')).toBe(false);
    expect(isValidDay('2026-04-31')).toBe(false);
    expect(isValidDay('2026-13-01')).toBe(false);
    expect(isValidDay('2026-00-10')).toBe(false);
    expect(isValidDay('2026-1-01')).toBe(false);
    expect(isValidDay('2026-01-01T00:00')).toBe(false);
  });
});

describe('addDays', () => {
  test('crosses month, year, and leap-day boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(addDays('2026-12-09', 0)).toBe('2026-12-09');
  });

  test('matches a UTC calendar walk over three years, leap year included', () => {
    const walked: string[] = [];
    const reference: string[] = [];
    let day = '2026-01-01';
    for (let i = 1; i <= 3 * 366; i++) {
      day = addDays(day, 1);
      walked.push(day);
      reference.push(new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
    }
    expect(walked).toEqual(reference);
    expect(addDays('2026-01-01', 3 * 366)).toBe('2029-01-03');
  });

  test('ignores daylight-saving changes in the local zone', () => {
    inZone('America/New_York', () => {
      expect(addDays('2026-03-07', 1)).toBe('2026-03-08');
      expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
      expect(addDays('2026-11-01', 1)).toBe('2026-11-02');
      expect(addDays('2026-11-02', -1)).toBe('2026-11-01');
    });
  });

  test('rejects invalid days, fractional offsets, and out-of-range results', () => {
    expect(() => addDays('2026-02-30', 1)).toThrow(RangeError);
    expect(() => addDays('2026-12-09', 0.5)).toThrow(RangeError);
    expect(() => addDays('9999-12-31', 1)).toThrow(RangeError);
  });
});

describe('ISO weeks', () => {
  test('weekdays run Monday (0) to Sunday (6)', () => {
    expect(isoWeekday('2026-12-07')).toBe(0);
    expect(isoWeekday('2026-12-09')).toBe(2);
    expect(isoWeekday('2026-12-13')).toBe(6);
    expect(isoWeekday('1970-01-01')).toBe(3);
  });

  test('a week spans Monday to Sunday, whichever day it is asked from', () => {
    for (const day of ['2026-12-07', '2026-12-09', '2026-12-13']) {
      expect(weekStart(day)).toBe('2026-12-07');
      expect(weekEnd(day)).toBe('2026-12-13');
    }
    expect(weekStart('2026-12-14')).toBe('2026-12-14');
  });

  test('a week can straddle the new year', () => {
    expect(weekStart('2027-01-01')).toBe('2026-12-28');
    expect(weekEnd('2026-12-29')).toBe('2027-01-03');
  });
});

describe('date expressions', () => {
  const today = '2026-12-09';

  test('resolve against today', () => {
    expect(resolveDateExpr('today', today)).toBe('2026-12-09');
    expect(resolveDateExpr('today+1', today)).toBe('2026-12-10');
    expect(resolveDateExpr('today+30', today)).toBe('2027-01-08');
    expect(resolveDateExpr('today-9', today)).toBe('2026-11-30');
    expect(resolveDateExpr('today+0', today)).toBe('2026-12-09');
    expect(resolveDateExpr('week_start', today)).toBe('2026-12-07');
    expect(resolveDateExpr('week_end', today)).toBe('2026-12-13');
    expect(resolveDateExpr('2025-06-01', today)).toBe('2025-06-01');
  });

  test('week bounds on a Sunday and a Monday', () => {
    expect(resolveDateExpr('week_start', '2026-12-13')).toBe('2026-12-07');
    expect(resolveDateExpr('week_end', '2026-12-13')).toBe('2026-12-13');
    expect(resolveDateExpr('week_start', '2026-12-14')).toBe('2026-12-14');
    expect(resolveDateExpr('week_end', '2026-12-14')).toBe('2026-12-20');
  });

  test('anything else is not an expression', () => {
    for (const bad of [
      'tomorrow',
      'today+',
      'today +1',
      'today+1.5',
      'today+123456',
      '2026-02-30',
    ]) {
      expect(isDateExpr(bad)).toBe(false);
      expect(resolveDateExpr(bad, today)).toBeNull();
    }
    for (const good of [
      'today',
      'today-3',
      'today+12345',
      'week_start',
      'week_end',
      '2026-02-28',
    ]) {
      expect(isDateExpr(good)).toBe(true);
    }
  });

  test('an offset past year 9999 does not resolve', () => {
    expect(resolveDateExpr('today+99999', '9900-01-01')).toBeNull();
  });
});
