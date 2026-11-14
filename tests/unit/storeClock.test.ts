import { expect, it } from 'vitest';
import { isValidTimezone, shiftDateKey, storeDateKey } from '../../src/lib/storeClock';

it('uses tenant civil dates independently of device dates and shifts calendar days', () => {
  const now = new Date('2026-11-14T03:30:00Z');
  expect(storeDateKey(now, 'America/Manaus')).toBe('2026-11-13');
  expect(storeDateKey(now, 'America/Sao_Paulo')).toBe('2026-11-14');
  expect(shiftDateKey('2026-12-31', 1)).toBe('2027-01-01');
  expect(shiftDateKey('2024-03-01', -1)).toBe('2024-02-29');
  expect(isValidTimezone('invalid/timezone')).toBe(false);
  expect(isValidTimezone('America/Manaus')).toBe(true);
});
