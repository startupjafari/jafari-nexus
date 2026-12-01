import { beforeEach, describe, expect, it } from 'vitest';
import type { SessionInfo } from '@jafari-nexus/shared-types';

import { useSessions } from './sessions';

const info = (state: SessionInfo['state'], revision: number, id = 's1'): SessionInfo => ({
  id,
  kind: { type: 'local', shellId: 'sh', shellName: 'sh' },
  logging: null,
  title: 'sh',
  state,
  exit: null,
  error: null,
  createdAt: 1,
  revision,
});

describe('sessions store', () => {
  beforeEach(() =>
    useSessions.setState({ sessions: { s1: info('connecting', 1) }, remoteTitles: {} }),
  );

  it('applies newer state and ignores stale snapshots that arrive later', () => {
    const { applyEvent } = useSessions.getState();
    applyEvent({ type: 'sessionChanged', session: info('error', 3) });
    // A list response requested before the error, delivered after it:
    applyEvent({ type: 'sessionChanged', session: info('connecting', 2) });
    expect(useSessions.getState().sessions.s1?.state).toBe('error');
  });

  it('ignores sessions this window did not open', () => {
    useSessions
      .getState()
      .applyEvent({ type: 'sessionChanged', session: info('error', 9, 'other') });
    expect(Object.keys(useSessions.getState().sessions)).toEqual(['s1']);
  });

  it('forgets a session the core closed', () => {
    useSessions.getState().applyEvent({ type: 'sessionClosed', id: 's1' });
    expect(useSessions.getState().sessions).toEqual({});
  });
});
