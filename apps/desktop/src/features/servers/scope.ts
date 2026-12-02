import type { ConnectionGroup, SshProfile } from '@jafari-terminal/shared-types';

import type { ServersScope } from '../../stores/ui';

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
  const mod10 = n % 10;
  const mod100 = n % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? 'сервер'
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? 'сервера'
        : 'серверов';
  return `${n} ${word}`;
}

/** `host` or `host:port` (port off 22). */
export function hostPort(p: Pick<SshProfile, 'host' | 'port'>): string {
  return p.port === 22 ? p.host : `${p.host}:${p.port}`;
}

/** A date and time for people, or «—». */
export function formatWhen(ms: number | null): string {
  return ms ? new Date(ms).toLocaleString('ru-RU') : '—';
}
