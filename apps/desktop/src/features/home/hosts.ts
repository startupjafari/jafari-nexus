import { useEffect, useState } from 'react';
import type { SshProfile } from '@jafari-terminal/shared-types';

import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useProfiles } from '../../stores/profiles';
import { toast } from '../../stores/toasts';
import { DISK_ALERT_PCT, duration, LONG_UPTIME_SECS, pct } from '../metrics/format';
import type { KnownHost } from '../metrics/store';

/**
 * What the Домой page works out from the saved servers and the metrics
 * store: the quick-connect address, the recent servers, what needs
 * attention. Plain functions, so the rules read (and test) apart from the
 * page.
 */

// ---- Quick connect: `user@host:port`.

export interface QuickTarget {
  user: string | null;
  host: string;
  port: number | null;
}

export type ParsedTarget = { ok: true; target: QuickTarget } | { ok: false; error: string };

/** Host names and IPv4 addresses. */
const HOST_NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;
/** IPv6, with an optional zone (`fe80::1%eth0`). */
const IPV6 = /^[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*(%[A-Za-z0-9._-]+)?$/;
const USER = /^[^\s@:]+$/;

const fail = (error: string): ParsedTarget => ({ ok: false, error });

/**
 * `user@host:port`, user and port optional; IPv6 as `[addr]:port` or a bare
 * address without a port. An `ssh://` prefix is dropped.
 */
export function parseQuickTarget(text: string): ParsedTarget {
  let s = text.trim().replace(/^ssh:\/\//i, '');
  if (!s) return fail('Введите адрес: user@host:port');
  if (/\s/.test(s)) return fail('Адрес пишется без пробелов: user@host:port');
  let user: string | null = null;
  const at = s.lastIndexOf('@');
  if (at >= 0) {
    user = s.slice(0, at);
    s = s.slice(at + 1);
    if (!user) return fail('Не указан пользователь перед @');
    if (!USER.test(user)) return fail('Неверное имя пользователя');
  }
  let host = s;
  let portText: string | null = null;
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end < 0) return fail('IPv6-адрес пишется в скобках: [адрес]:порт');
    host = s.slice(1, end);
    const rest = s.slice(end + 1);
    if (rest && !rest.startsWith(':')) return fail('После ] может идти только :порт');
    if (rest) portText = rest.slice(1);
    if (!IPV6.test(host)) return fail('Неверный IPv6-адрес');
  } else if (s.indexOf(':') !== s.lastIndexOf(':')) {
    // Several colons: a bare IPv6 address, no port (`[addr]:port` gives one).
    if (!IPV6.test(s)) return fail('Неверный адрес хоста');
  } else {
    const colon = s.indexOf(':');
    if (colon >= 0) {
      host = s.slice(0, colon);
      portText = s.slice(colon + 1);
    }
    if (!host) return fail('Не указан хост');
    if (!HOST_NAME.test(host)) return fail('Неверный адрес хоста');
  }
  let port: number | null = null;
  if (portText !== null) {
    port = /^\d{1,5}$/.test(portText) ? Number(portText) : 0;
    if (port < 1 || port > 65535) return fail('Порт — число от 1 до 65535');
  }
  return { ok: true, target: { user, host, port } };
}

/**
 * The saved server an address means: the same host (any case) and, when
 * typed, the same port and user — otherwise port 22 first, then the last
 * connected. A bare word may also be a server's name.
 */
export function findProfile(profiles: readonly SshProfile[], t: QuickTarget): SshProfile | null {
  const host = t.host.toLowerCase();
  const byHost = profiles.filter(
    (p) =>
      p.host.toLowerCase() === host &&
      (t.port === null || p.port === t.port) &&
      (t.user === null || p.username === t.user),
  );
  const byName =
    t.user === null && t.port === null ? profiles.filter((p) => p.name.toLowerCase() === host) : [];
  const pool = byHost.length > 0 ? byHost : byName;
  return (
    [...pool].sort(
      (a, b) =>
        Number(b.port === 22) - Number(a.port === 22) ||
        (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0),
    )[0] ?? null
  );
}

/** `host:port` as typed into ssh: IPv6 in brackets. */
export function address(host: string, port: number): string {
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
}

// ---- Recent servers.

export const RECENT_MAX = 6;

/** The last connected first; never-connected ones after (favourites, then by name). */
export function recentServers(profiles: readonly SshProfile[]): SshProfile[] {
  return [...profiles]
    .sort(
      (a, b) =>
        (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0) ||
        Number(b.favorite) - Number(a.favorite) ||
        a.name.localeCompare(b.name, 'ru'),
    )
    .slice(0, RECENT_MAX);
}

// ---- Needs attention.

export type AlertKind = 'disk' | 'updates' | 'uptime';

export interface HostAlert {
  profile: SshProfile;
  kind: AlertKind;
  severity: 'crit' | 'warn';
  reason: string;
  value: string;
  /** When the data was taken. */
  at: number;
}

const KIND_ORDER: AlertKind[] = ['disk', 'updates', 'uptime'];

/**
 * Servers whose last known data (`useMetrics.byProfile`, written with every
 * live probe) shows pending updates, a root file system past
 * `DISK_ALERT_PCT` or an uptime past `LONG_UPTIME_SECS`. Critical first.
 */
export function hostAlerts(
  profiles: readonly SshProfile[],
  known: Readonly<Record<string, KnownHost>>,
): HostAlert[] {
  const out: HostAlert[] = [];
  for (const profile of profiles) {
    const k = known[profile.id];
    if (!k) continue;
    const { sample, info, at } = k;
    if (sample?.disk != null && sample.disk > DISK_ALERT_PCT)
      out.push({
        profile,
        kind: 'disk',
        severity: 'crit',
        reason: 'Диск / почти заполнен',
        value: pct(sample.disk),
        at,
      });
    const updates = info?.updates;
    if (updates && updates.total > 0)
      out.push({
        profile,
        kind: 'updates',
        severity: updates.security > 0 ? 'crit' : 'warn',
        reason:
          updates.security > 0
            ? `Доступны обновления, из них безопасности: ${updates.security}`
            : 'Доступны обновления',
        value: String(updates.total),
        at,
      });
    if (sample?.uptime != null && sample.uptime > LONG_UPTIME_SECS)
      out.push({
        profile,
        kind: 'uptime',
        severity: 'warn',
        reason: 'Давно не перезагружался',
        value: duration(sample.uptime),
        at,
      });
  }
  const rank = (a: HostAlert) => (a.severity === 'crit' ? 0 : 1);
  return out.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.profile.name.localeCompare(b.profile.name, 'ru'),
  );
}

// ---- Page helpers.

/** The current time, ticking every `ms`: «5 мин назад» stays true on an open page. */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/** Imports the hosts of `~/.ssh/config` as servers and says how many. */
export async function importSshConfig(): Promise<void> {
  try {
    const r = await api.profilesImportSshConfig();
    // The core announces the change too; the list is fresh before the toast.
    await useProfiles.getState().load();
    toast.success(`Импортировано: ${r.added}, пропущено: ${r.skipped}`);
  } catch (e) {
    toast.error(describeError(e));
  }
}
