import { beforeEach, describe, expect, it } from 'vitest';
import type { SessionInfo } from '@jafari-nexus/shared-types';

import { useSessions } from './sessions';

const info = (state: SessionInfo['state'], revision: number): SessionInfo => ({
  id: 's1',
  kind: { type: 'local', shellId: 'sh', shellName: 'sh' },
  title: 'sh',
  state,
  exit: null,
  error: null,
  createdAt: 1,
  revision,
});

describe('sessions store', () => {
  beforeEach(() =>
    useSessions.setState({
      tabs: [{ id: 's1', info: info('connecting', 1), remoteTitle: null }],
      activeId: 's1',
    }),
  );

  it('applies newer state and ignores stale snapshots that arrive later', () => {
    const { applyEvent } = useSessions.getState();
    applyEvent({ type: 'sessionChanged', session: info('error', 3) });
    // A list response requested before the error, delivered after it:
    applyEvent({ type: 'sessionChanged', session: info('connecting', 2) });
    expect(useSessions.getState().tabs[0]?.info.state).toBe('error');
  });

  it('ignores events for sessions without a tab', () => {
    useSessions
      .getState()
      .applyEvent({ type: 'sessionChanged', session: { ...info('error', 9), id: 'other' } });
    expect(useSessions.getState().tabs).toHaveLength(1);
  });
});
