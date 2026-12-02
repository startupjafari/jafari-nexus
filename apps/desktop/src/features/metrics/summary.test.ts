import { describe, expect, it } from 'vitest';

import { profile, sshSession } from '../sidebar/fixtures';
import { fleetSummary, onlineProfileIds } from './summary';

const local = (id: string, state: 'connected' | 'disconnected' = 'connected') => ({
  ...sshSession(id, 'x', state),
  kind: { type: 'local' as const, shellId: 'bash', shellName: 'bash' },
});

describe('fleet summary', () => {
  it('counts saved servers, the online ones, connected sessions and running tunnels', () => {
    const profiles = [profile({ id: 'a' }), profile({ id: 'b' }), profile({ id: 'c' })];
    const sessions = {
      s1: sshSession('s1', 'a', 'connected'),
      // Two sessions to one server: one server online.
      s2: sshSession('s2', 'a', 'connected'),
      s3: sshSession('s3', 'b', 'reconnecting'),
      // Its profile was deleted: a session, not a server.
      s4: sshSession('s4', 'gone', 'connected'),
      l1: local('l1'),
      l2: local('l2', 'disconnected'),
    };
    const statuses = { t1: { state: 'running' as const }, t2: { state: 'stopped' as const } };
    expect(fleetSummary(profiles, sessions, 2, statuses)).toEqual({
      servers: 3,
      online: 1,
      sessions: 4,
      ssh: 3,
      local: 1,
      tunnels: 1,
      tunnelsTotal: 2,
    });
    expect(onlineProfileIds(sessions)).toEqual(['a', 'gone']);
  });

  it('nothing at all: zeros', () => {
    expect(fleetSummary([], {}, 0, {})).toEqual({
      servers: 0,
      online: 0,
      sessions: 0,
      ssh: 0,
      local: 0,
      tunnels: 0,
      tunnelsTotal: 0,
    });
  });
});
