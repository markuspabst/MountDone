/** Calendar-day helpers. A DateKey (`YYYY-MM-DD`) is a day in the user's local time zone. */

const DAYS_PER_WEEK = 7;

export const WeekStart = { Sunday: 0, Monday: 1 } as const;
export type WeekStart = (typeof WeekStart)[keyof typeof WeekStart];

export function toDateKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Local midnight of the given day. */
export function fromDateKey(key: string): Date {
  const [year, month, day] = key.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`Invalid date key: ${key}`);
  }
  return new Date(year, month - 1, day);
}

export function addDays(key: string, days: number): string {
  const date = fromDateKey(key);
  date.setDate(date.getDate() + days);
  return toDateKey(date);
}

export function startOfWeek(key: string, weekStart: WeekStart): string {
  const offset = (fromDateKey(key).getDay() - weekStart + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  return addDays(key, -offset);
}

export function weekDays(weekStartKey: string): string[] {
  return Array.from({ length: DAYS_PER_WEEK }, (_, i) => addDays(weekStartKey, i));
}

/** Half-open interval [start, end) covering the local days from `firstDay` through `lastDay`. */
export function dayRange(firstDay: string, lastDay: string): { start: Date; end: Date } {
  return { start: fromDateKey(firstDay), end: fromDateKey(addDays(lastDay, 1)) };
}
