import { parseMoneyEUR } from '@/lib/money';

const INTERVAL_MONTHS: Record<string, number> = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 };
const MAX_RECURRING_AMOUNT = 1e12;

/** New writes require positive cents. Keep legacy validation for restore and untouched amounts. */
export function parseRecurringAmount(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  try {
    const amount = Number(parseMoneyEUR(value)) / 100;
    return amount > 0 && amount <= MAX_RECURRING_AMOUNT ? amount : null;
  } catch {
    return null;
  }
}

function validate(interval: string, day: number, date: Date) {
  if (!INTERVAL_MONTHS[interval] || !Number.isInteger(day) || day < 1 || day > 31 || !Number.isFinite(date.getTime())) {
    throw new Error('Ungültiges Intervall, Datum oder ungültiger Monatstag');
  }
}

export function calculateNextExecution(interval: string, day: number, from: Date = new Date()): Date {
  validate(interval, day, from);
  // Older schedules used host-local midnight. Preserve the old reference month
  // for timestamps still recognizable on this host and write the next day in UTC.
  const legacyLocalMidnight = from.getTime() % 86_400_000 !== 0 &&
    from.getHours() === 0 && from.getMinutes() === 0 && from.getSeconds() === 0 && from.getMilliseconds() === 0;
  const year = legacyLocalMidnight ? from.getFullYear() : from.getUTCFullYear();
  const month = legacyLocalMidnight ? from.getMonth() : from.getUTCMonth();
  return utcScheduleDay(year, month + INTERVAL_MONTHS[interval], day);
}

export function firstExecution(interval: string, day: number, start: Date): Date {
  validate(interval, day, start);
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth();
  const first = utcScheduleDay(year, month, day);
  return first.getUTCDate() < start.getUTCDate()
    ? utcScheduleDay(year, month + INTERVAL_MONTHS[interval], day)
    : first;
}

function utcScheduleDay(year: number, month: number, day: number): Date {
  const lastDay = new Date(0);
  lastDay.setUTCFullYear(year, month + 1, 0);
  const date = new Date(0);
  date.setUTCFullYear(year, month, Math.min(day, lastDay.getUTCDate()));
  return date;
}

export function endOfDay(date: Date): Date {
  const result = new Date(date);
  result.setUTCHours(23, 59, 59, 999);
  return result;
}

export function validateRecurringValues(value: {
  amount: unknown; interval: unknown; dayOfMonth: unknown; taxDeductiblePercentage?: unknown;
  startDate?: unknown; endDate?: unknown; taxRelevant?: unknown; isActive?: unknown;
}): string | null {
  if (!Number.isFinite(Number(value.amount)) || Number(value.amount) <= 0 || Number(value.amount) > MAX_RECURRING_AMOUNT) return 'Ungültiger Betrag';
  if (typeof value.interval !== 'string' || !INTERVAL_MONTHS[value.interval.toUpperCase()]) return 'Ungültiges Intervall';
  const day = Number(value.dayOfMonth);
  if (!Number.isInteger(day) || day < 1 || day > 31) return 'Ungültiger Monatstag';
  const percentage = value.taxDeductiblePercentage == null ? 100 : Number(value.taxDeductiblePercentage);
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) return 'Ungültiger Abzugsanteil';
  for (const field of [value.taxRelevant, value.isActive]) if (field !== undefined && typeof field !== 'boolean') return 'Ungültiger Wahrheitswert';
  const start = value.startDate == null ? new Date() : new Date(String(value.startDate));
  const end = value.endDate == null || value.endDate === '' ? null : new Date(String(value.endDate));
  if (!Number.isFinite(start.getTime()) || (end && (!Number.isFinite(end.getTime()) || endOfDay(end) < start))) return 'Ungültiger Zeitraum';
  return null;
}
