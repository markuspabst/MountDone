import { describe, expect, it } from 'vitest';
import { addDays, dayRange, startOfWeek, toDateKey, WeekStart, weekDays } from './dates.ts';

describe('dates', () => {
  it('formats local dates as keys', () => {
    expect(toDateKey(new Date(2026, 0, 5))).toBe('2026-01-05');
  });

  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('finds the start of the week', () => {
    // 2026-12-10 is a Thursday.
    expect(startOfWeek('2026-12-10', WeekStart.Monday)).toBe('2026-12-07');
    expect(startOfWeek('2026-12-10', WeekStart.Sunday)).toBe('2026-12-06');
    expect(startOfWeek('2026-12-07', WeekStart.Monday)).toBe('2026-12-07');
    expect(startOfWeek('2026-12-06', WeekStart.Monday)).toBe('2026-11-30');
  });

  it('lists seven week days', () => {
    expect(weekDays('2026-12-07')).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ]);
  });

  it('builds a half-open day range', () => {
    const { start, end } = dayRange('2026-12-07', '2026-12-13');
    expect(start).toEqual(new Date(2026, 11, 7));
    expect(end).toEqual(new Date(2026, 11, 14));
  });
});
