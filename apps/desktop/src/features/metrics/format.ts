/**
 * How metric values read: levels by threshold and short Russian units.
 * One place for the status bar chips, their tooltips and the Home cards.
 */

/** < 70 % — ok, 70–90 % — warn, > 90 % — critical. */
export type Level = 'ok' | 'warn' | 'crit' | 'none';

export function level(pct: number | null | undefined): Level {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return 'none';
  if (pct > 90) return 'crit';
  if (pct >= 70) return 'warn';
  return 'ok';
}

/** Load 1m as a share of the CPUs (1.0 per CPU = 100 %); unknown CPU count — 1. */
export function loadPct(load1: number | null, cpus: number | null): number | null {
  if (load1 === null) return null;
  return (load1 / Math.max(1, cpus ?? 1)) * 100;
}

export const DASH = '—';

export function pct(n: number | null | undefined): string {
  return n === null || n === undefined ? DASH : `${Math.round(n)}%`;
}

const UNITS = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];

export function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return DASH;
  let v = n;
  let u = 0;
  while (v >= 1024 && u < UNITS.length - 1) {
    v /= 1024;
    u += 1;
  }
  return `${v >= 10 || u === 0 ? Math.round(v) : v.toFixed(1)} ${UNITS[u]}`;
}

/** Bytes per second, compact: «1.2 МБ/с». */
export function rate(n: number | null | undefined): string {
  return n === null || n === undefined ? DASH : `${bytes(n)}/с`;
}

/** Seconds as «12 д 3 ч», «3 ч 5 мин», «5 мин». */
export function duration(secs: number | null | undefined): string {
  if (secs === null || secs === undefined || !Number.isFinite(secs)) return DASH;
  const s = Math.max(0, Math.floor(secs));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} д ${h} ч`;
  if (h > 0) return `${h} ч ${m} мин`;
  return `${m} мин`;
}

/** Session clock: «00:42», «1:05:09». */
export function clock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function load(n: number | null | undefined): string {
  return n === null || n === undefined ? DASH : n.toFixed(2);
}

/** «только что», «5 мин назад», «3 ч назад», «2 д назад». */
export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, (now - at) / 1000);
  if (s < 60) return 'только что';
  if (s < 3600) return `${Math.floor(s / 60)} мин назад`;
  if (s < 86400) return `${Math.floor(s / 3600)} ч назад`;
  return `${Math.floor(s / 86400)} д назад`;
}

/** Uptime past which a host «needs attention» (kernel updates wait for a reboot). */
export const LONG_UPTIME_SECS = 90 * 86400;
/** Root file system use past which a host «needs attention». */
export const DISK_ALERT_PCT = 90;
