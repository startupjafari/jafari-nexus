import { describe, expect, it } from 'vitest';

import {
  ago,
  bytes,
  DASH,
  duration,
  freshness,
  isStale,
  level,
  load,
  loadPct,
  pct,
  pendingUpdates,
  plural,
  rate,
  STALE_MS,
  updatesText,
} from './format';

describe('metric levels', () => {
  it('70/90 % on the value as shown: the colour never contradicts the number', () => {
    expect(level(null)).toBe('none');
    expect(level(undefined)).toBe('none');
    expect(level(Number.NaN)).toBe('none');
    expect(level(0)).toBe('ok');
    expect(level(69.4)).toBe('ok');
    // Reads «70%» — the warn colour, not green.
    expect(pct(69.6)).toBe('70%');
    expect(level(69.6)).toBe('warn');
    expect(level(90)).toBe('warn');
    // Reads «90%» — still warn, not red.
    expect(pct(90.4)).toBe('90%');
    expect(level(90.4)).toBe('warn');
    expect(level(90.6)).toBe('crit');
    expect(level(100)).toBe('crit');
  });

  it('judges Load 1m against the CPU count', () => {
    expect(loadPct(null, 4)).toBeNull();
    expect(loadPct(2, 4)).toBe(50);
    expect(loadPct(2, null)).toBe(200);
    expect(level(loadPct(3.7, 4))).toBe('crit');
  });
});

describe('metric units', () => {
  it('percent: whole, no space; unknown — a dash', () => {
    expect(pct(23.4)).toBe('23%');
    expect(pct(null)).toBe(DASH);
    expect(pct(Number.POSITIVE_INFINITY)).toBe(DASH);
  });

  it('bytes in binary units, one decimal below 10', () => {
    expect(bytes(512)).toBe('512 Б');
    expect(bytes(1536)).toBe('1.5 КБ');
    expect(bytes(10 * 1024 ** 2)).toBe('10 МБ');
    expect(bytes(9.97 * 1024 ** 3)).toBe('10 ГБ');
    expect(bytes(-1)).toBe(DASH);
    expect(bytes(null)).toBe(DASH);
    expect(rate(2048)).toBe('2.0 КБ/с');
    expect(rate(null)).toBe(DASH);
  });

  it('durations, load averages', () => {
    expect(duration(59)).toBe('0 мин');
    expect(duration(3 * 3600 + 5 * 60)).toBe('3 ч 5 мин');
    expect(duration(12 * 86400 + 3 * 3600)).toBe('12 д 3 ч');
    expect(duration(null)).toBe(DASH);
    expect(load(0.5)).toBe('0.50');
    expect(load(undefined)).toBe(DASH);
  });

  it('Russian plurals', () => {
    const w = (n: number) => plural(n, 'сессия', 'сессии', 'сессий');
    expect([0, 1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111].map(w)).toEqual([
      'сессий',
      'сессия',
      'сессии',
      'сессии',
      'сессий',
      'сессий',
      'сессий',
      'сессий',
      'сессия',
      'сессии',
      'сессий',
      'сессия',
      'сессий',
    ]);
  });
});

describe('sample age', () => {
  const now = 1_000_000_000;
  it('reads in seconds, minutes, hours, days', () => {
    expect(ago(now - 2_000, now)).toBe('только что');
    expect(ago(now - 12_000, now)).toBe('12 с назад');
    expect(ago(now - 5 * 60_000, now)).toBe('5 мин назад');
    expect(ago(now - 3 * 3_600_000, now)).toBe('3 ч назад');
    expect(ago(now - 2 * 86_400_000, now)).toBe('2 д назад');
    // A clock that moved back is not «in the future».
    expect(ago(now + 10_000, now)).toBe('только что');
    expect(ago(Number.NaN, now)).toBe(DASH);
  });

  it('marks a sample older than STALE_MS as stale', () => {
    expect(isStale(now - STALE_MS, now)).toBe(false);
    expect(isStale(now - STALE_MS - 1, now)).toBe(true);
    expect(isStale(null, now)).toBe(true);
    expect(freshness(now - 12_000, now)).toEqual({ text: 'Обновлено 12 с назад', stale: false });
    expect(freshness(now - 3 * 3_600_000, now)).toEqual({ text: 'Данные 3 ч назад', stale: true });
    expect(freshness(undefined, now)).toBeNull();
  });
});

describe('pending updates', () => {
  it('unknown or nothing pending: nothing to show, never «0»', () => {
    expect(pendingUpdates(null)).toBeNull();
    expect(pendingUpdates(undefined)).toBeNull();
    expect(pendingUpdates({ total: 0, security: 0 })).toBeNull();
    expect(pendingUpdates({ total: Number.NaN, security: 1 })).toBeNull();
  });

  it('keeps the security count within the total (ESM lines)', () => {
    expect(pendingUpdates({ total: 5, security: 10 })).toEqual({ total: 5, security: 5 });
    expect(pendingUpdates({ total: 5, security: -1 })).toEqual({ total: 5, security: 0 });
  });

  it('says both counts with plurals', () => {
    expect(updatesText({ total: 1, security: 0 })).toBe('1 обновление');
    expect(updatesText({ total: 3, security: 0 })).toBe('3 обновления');
    expect(updatesText({ total: 12, security: 3 })).toBe('12 обновлений, из них 3 — безопасности');
    expect(updatesText({ total: 21, security: 1 })).toBe('21 обновление, из них 1 — безопасности');
  });
});
