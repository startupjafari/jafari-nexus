import type { ConnectionGroup, SshProfile } from '@jafari-terminal/shared-types';

import type { ServersScope } from '../../stores/ui';
import { plural } from '../metrics/format';

const byName = new Intl.Collator(['ru', 'en'], { numeric: true, sensitivity: 'base' });

/** Servers by name, naturally («web2» before «web10»): the table's tie order. */
export function sortedByName(profiles: readonly SshProfile[]): SshProfile[] {
  return [...profiles].sort((a, b) => byName.compare(a.name, b.name) || a.id.localeCompare(b.id));
}

/** The servers a scope lists. A group that no longer exists lists nothing. */
export function serversIn(profiles: readonly SshProfile[], scope: ServersScope): SshProfile[] {
  switch (scope.type) {
    case 'all':
      return [...profiles];
    case 'favorites':
      return profiles.filter((p) => p.favorite);
    case 'group':
      return profiles.filter((p) => p.groupId === scope.id);
  }
}

/**
 * The servers matching a filter: every word of `query` (any case) is found in
 * the name, the address (`host:port`), the user or the group's name.
 */
export function filterServers(
  profiles: readonly SshProfile[],
  query: string,
  groups: readonly ConnectionGroup[],
): SshProfile[] {
  const words = query.toLocaleLowerCase('ru').split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...profiles];
  const groupName = new Map(groups.map((g) => [g.id, g.name]));
  return profiles.filter((p) => {
    const text = [p.name, hostPort(p), p.username, p.groupId ? groupName.get(p.groupId) : '']
      .join('\n')
      .toLocaleLowerCase('ru');
    return words.every((w) => text.includes(w));
  });
}

/** The title of the servers view for a scope. */
export function scopeTitle(scope: ServersScope, groups: readonly ConnectionGroup[]): string {
  switch (scope.type) {
    case 'all':
      return 'Все серверы';
    case 'favorites':
      return 'Избранное';
    case 'group':
      return groups.find((g) => g.id === scope.id)?.name ?? 'Группа';
  }
}

export function sameScope(a: ServersScope, b: ServersScope): boolean {
  return a.type === b.type && (a.type !== 'group' || (b.type === 'group' && a.id === b.id));
}

/** «3 сервера», «1 сервер», «5 серверов». */
export function serversCount(n: number): string {
  return `${n} ${plural(n, 'сервер', 'сервера', 'серверов')}`;
}

/**
 * `host` or `host:port` (port off 22) — how a server's address reads
 * everywhere (table, inspector, Домой cards, status bar). An IPv6 address
 * with a port is bracketed, as ssh takes it: `[fe80::1]:2222`.
 */
export function hostPort(p: Pick<SshProfile, 'host' | 'port'>): string {
  if (p.port === 22) return p.host;
  return p.host.includes(':') ? `[${p.host}]:${p.port}` : `${p.host}:${p.port}`;
}

/** A date and time for people, or «—». */
export function formatWhen(ms: number | null): string {
  return ms ? new Date(ms).toLocaleString('ru-RU') : '—';
}
