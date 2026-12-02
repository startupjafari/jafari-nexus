import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionInfo } from '@jafari-terminal/shared-types';

import { notify } from '../app/notify';
import { useSessions } from './sessions';

vi.mock('../app/notify', () => ({ notify: vi.fn(), notifyBatched: vi.fn() }));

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

  it('tells the OS when an SSH connection is lost for good, once', () => {
    const notified = vi.mocked(notify);
    notified.mockReset();
    const ssh = (state: SessionInfo['state'], revision: number): SessionInfo => ({
      ...info(state, revision, 'ssh1'),
      kind: {
        type: 'ssh',
        profileId: 'p1',
        profileName: 'web1',
        host: 'h',
        port: 22,
        username: 'u',
        viaJump: false,
      },
      error: state === 'error' ? { code: 'ssh.timeout', message: 'timeout' } : null,
    });
    useSessions.setState({ sessions: { ssh1: ssh('connected', 1) } });
    const { applyEvent } = useSessions.getState();
    applyEvent({ type: 'sessionChanged', session: ssh('reconnecting', 2) });
    expect(notified).not.toHaveBeenCalled();
    applyEvent({ type: 'sessionChanged', session: ssh('error', 3) });
    // A stale snapshot crossing in flight changes nothing.
    applyEvent({ type: 'sessionChanged', session: ssh('reconnecting', 2) });
    expect(notified).toHaveBeenCalledTimes(1);
    expect(notified).toHaveBeenCalledWith({
      subject: 'session:ssh1',
      title: 'Соединение потеряно: web1',
      body: 'Истекло время ожидания ответа сервера.',
    });
  });
});
