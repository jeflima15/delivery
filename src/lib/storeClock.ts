export const DEFAULT_STORE_TIMEZONE = 'America/Sao_Paulo';

export function isValidTimezone(value: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: value }).format(); return true; }
  catch { return false; }
}

export function storeDateKey(date = new Date(), timezone = DEFAULT_STORE_TIMEZONE): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

// Calendar arithmetic on a civil date, independent of the device timezone and DST.
export function shiftDateKey(key: string, days: number): string {
  const date = new Date(`${key}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
