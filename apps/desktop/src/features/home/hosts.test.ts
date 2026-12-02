import { describe, expect, it } from 'vitest';

import type { Sample } from '../metrics/parse';
import type { KnownHost } from '../metrics/store';
import { profile } from '../sidebar/fixtures';
import {
  findProfile,
  hostAlerts,
  importSummary,
  parseQuickTarget,
  recentServers,
  RECENT_MAX,
} from './hosts';

function sample(over: Partial<Sample> = {}): Sample {
  return {
    at: 1,
    cpu: 10,
    mem: 10,
    memUsed: 1,
    memTotal: 10,
    disk: 10,
    diskUsed: 1,
    diskSize: 10,
    load1: 0.1,
    load5: 0.1,
    load15: 0.1,
    rx: 0,
    tx: 0,
    uptime: 3600,
    ...over,
  };
}

const known = (
  s: Partial<Sample> | null,
  updates: { total: number; security: number } | null = null,
): KnownHost => ({
  at: 5_000,
  sample: s ? sample(s) : null,
  info: { os: null, kernel: null, cpus: 2, shell: null, updates, hostname: null },
});

describe('quick connect', () => {
  it('parses user@host:port, IPv6 and errors', () => {
    expect(parseQuickTarget('root@web:2222')).toEqual({
      ok: true,
      target: { user: 'root', host: 'web', port: 2222 },
    });
    expect(parseQuickTarget('ssh://[fe80::1]:22')).toEqual({
      ok: true,
      target: { user: null, host: 'fe80::1', port: 22 },
    });
    expect(parseQuickTarget('')).toMatchObject({ ok: false });
    expect(parseQuickTarget('web:99999')).toEqual({
      ok: false,
      error: 'Порт — число от 1 до 65535',
    });
  });

  it('finds the saved server by address or name', () => {
    const list = [
      profile({ id: 'a', host: 'web.example.com', port: 2222 }),
      profile({ id: 'b', host: 'WEB.example.com', port: 22 }),
      profile({ id: 'c', name: 'db' }),
    ];
    const t = (s: string) => {
      const r = parseQuickTarget(s);
      if (!r.ok) throw new Error(r.error);
      return r.target;
    };
    expect(findProfile(list, t('web.example.com'))?.id).toBe('b');
    expect(findProfile(list, t('web.example.com:2222'))?.id).toBe('a');
    expect(findProfile(list, t('db'))?.id).toBe('c');
    expect(findProfile(list, t('other@db'))).toBeNull();
  });
});

describe('recent servers', () => {
  it('last connected first, then favourites, then by name; at most six', () => {
    const list = [
      profile({ id: 'b' }),
      profile({ id: 'a' }),
      profile({ id: 'fav', favorite: true }),
      profile({ id: 'old', lastConnectedAt: 1 }),
      profile({ id: 'new', lastConnectedAt: 9 }),
      ...['x1', 'x2', 'x3'].map((id) => profile({ id })),
    ];
    const ids = recentServers(list).map((p) => p.id);
    expect(ids).toEqual(['new', 'old', 'fav', 'a', 'b', 'x1']);
    expect(ids).toHaveLength(RECENT_MAX);
  });
});

describe('needs attention', () => {
  const servers = [profile({ id: 'a' }), profile({ id: 'b' }), profile({ id: 'c' })];

  it('a disk at the red level, as its chip shows it', () => {
    // 90.4 reads «90%»: amber, not red — not listed.
    expect(hostAlerts(servers, { a: known({ disk: 90.4 }) })).toEqual([]);
    const [alert] = hostAlerts(servers, { a: known({ disk: 95 }) });
    expect(alert).toMatchObject({ kind: 'disk', severity: 'crit', value: '95%', at: 5_000 });
  });

  it('updates with both counts; unknown (not Debian/Ubuntu) — nothing, never «0»', () => {
    expect(hostAlerts(servers, { a: known(null, null) })).toEqual([]);
    expect(hostAlerts(servers, { a: known(null, { total: 0, security: 0 }) })).toEqual([]);
    const alerts = hostAlerts(servers, {
      a: known(null, { total: 12, security: 3 }),
      b: known(null, { total: 1, security: 0 }),
    });
    expect(alerts.map((x) => [x.profile.id, x.severity, x.reason, x.value])).toEqual([
      ['a', 'crit', 'Обновления безопасности', '12 обновлений, из них 3 — безопасности'],
      ['b', 'warn', 'Доступны обновления', '1 обновление'],
    ]);
  });

  it('a long uptime; critical first, then by kind and name', () => {
    const alerts = hostAlerts(servers, {
      c: known({ uptime: 100 * 86400 }),
      b: known({ disk: 99, uptime: 120 * 86400 }),
    });
    expect(alerts.map((x) => `${x.profile.id}:${x.kind}`)).toEqual([
      'b:disk',
      'b:uptime',
      'c:uptime',
    ]);
  });

  it('ignores damaged stored entries', () => {
    const bad = { at: Number.NaN, sample: sample({ disk: 99 }), info: null } as KnownHost;
    expect(hostAlerts(servers, { a: bad })).toEqual([]);
  });
});

describe('ssh config import summary', () => {
  it('says what happened, with plurals', () => {
    expect(importSummary(0, 0)).toBe('В ~/.ssh/config нет хостов для импорта');
    expect(importSummary(1, 0)).toBe('Добавлен 1 сервер');
    expect(importSummary(3, 0)).toBe('Добавлено 3 сервера');
    expect(importSummary(5, 2)).toBe('Добавлено 5 серверов; 2 хоста уже в списке');
    expect(importSummary(0, 1)).toBe('Новых серверов нет: 1 хост уже в списке');
  });
});
