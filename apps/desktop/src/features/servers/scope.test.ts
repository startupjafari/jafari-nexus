import { describe, expect, it } from 'vitest';

import { group, profile } from '../sidebar/fixtures';
import { filterServers, hostPort, serversCount, serversIn, sortedByName } from './scope';

describe('servers scope helpers', () => {
  it('address: port only off 22, IPv6 bracketed', () => {
    expect(hostPort({ host: 'web', port: 22 })).toBe('web');
    expect(hostPort({ host: 'web', port: 2222 })).toBe('web:2222');
    expect(hostPort({ host: 'fe80::1', port: 22 })).toBe('fe80::1');
    expect(hostPort({ host: 'fe80::1', port: 2222 })).toBe('[fe80::1]:2222');
  });

  it('counts with plurals', () => {
    expect([1, 2, 5, 11, 21].map(serversCount)).toEqual([
      '1 сервер',
      '2 сервера',
      '5 серверов',
      '11 серверов',
      '21 сервер',
    ]);
  });

  it('orders by name naturally, a stable base for the table sort', () => {
    const list = ['web10', 'Web2', 'api', 'web1'].map((id) => profile({ id }));
    expect(sortedByName(list).map((p) => p.id)).toEqual(['api', 'web1', 'Web2', 'web10']);
  });

  it('filters by every word in name, address, user and group', () => {
    const groups = [group({ id: 'g', name: 'Production' })];
    const list = [
      profile({ id: 'web', groupId: 'g' }),
      profile({ id: 'db', port: 5432, username: 'postgres' }),
      profile({ id: 'stage' }),
    ];
    const ids = (q: string) => filterServers(list, q, groups).map((p) => p.id);
    expect(ids('')).toEqual(['web', 'db', 'stage']);
    expect(ids('PROD')).toEqual(['web']);
    expect(ids(':5432')).toEqual(['db']);
    expect(ids('postgres db')).toEqual(['db']);
    expect(ids('postgres web')).toEqual([]);
    expect(ids('example.com')).toHaveLength(3);
  });

  it('lists a scope', () => {
    const list = [profile({ id: 'a', favorite: true }), profile({ id: 'b', groupId: 'g' })];
    expect(serversIn(list, { type: 'favorites' }).map((p) => p.id)).toEqual(['a']);
    expect(serversIn(list, { type: 'group', id: 'g' }).map((p) => p.id)).toEqual(['b']);
    expect(serversIn(list, { type: 'group', id: 'gone' })).toEqual([]);
  });
});
