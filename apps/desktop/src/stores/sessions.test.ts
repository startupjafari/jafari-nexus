import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionInfo } from '@jafari-terminal/shared-types';

import { notify } from '../app/notify';
import { getTerm, type TermHandle } from '../features/terminal/registry';
import { IpcError } from '../ipc/errors';
import { openLocalShell, useSessions } from './sessions';

vi.mock('../app/notify', () => ({ notify: vi.fn(), notifyBatched: vi.fn() }));
vi.mock('../features/terminal/registry', async (load) => ({
  ...(await load<typeof import('../features/terminal/registry')>()),
  getTerm: vi.fn(),
}));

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

  it('tells the remote PTY its size again once an SSH session connects', () => {
    const resync = vi.fn();
    vi.mocked(getTerm).mockReturnValue({ sizer: { resync } } as unknown as TermHandle);
    const ssh = (state: SessionInfo['state'], revision: number, id = 'ssh1'): SessionInfo => ({
      ...info(state, revision, id),
      kind: {
        type: 'ssh',
        profileId: 'p1',
        profileName: 'web1',
        host: 'h',
        port: 22,
        username: 'u',
        viaJump: false,
      },
    });
    useSessions.setState({ sessions: { ssh1: ssh('connecting', 1), s1: info('connecting', 1) } });
    const { applyEvent } = useSessions.getState();
    applyEvent({ type: 'sessionChanged', session: ssh('connected', 2) });
    expect(resync).toHaveBeenCalledTimes(1);
    applyEvent({ type: 'sessionChanged', session: ssh('connected', 3) }); // no transition
    applyEvent({ type: 'sessionChanged', session: info('connected', 2) }); // local: never stale
    expect(resync).toHaveBeenCalledTimes(1);
    applyEvent({ type: 'sessionChanged', session: ssh('reconnecting', 4) });
    applyEvent({ type: 'sessionChanged', session: ssh('connected', 5) });
    expect(resync).toHaveBeenCalledTimes(2);
    vi.mocked(getTerm).mockReset();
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

describe('local shell choice', () => {
  const notFound = () =>
    Promise.reject(new IpcError({ code: 'pty.shell_not_found', message: 'gone' }));

  it('falls back to the system shell when the default one is gone', async () => {
    const open = vi.fn((id: string | null) => (id === 'fish' ? notFound() : Promise.resolve(id)));
    await expect(openLocalShell(null, 'fish', open)).resolves.toBeNull();
    expect(open.mock.calls).toEqual([['fish'], [null]]);
  });

  it('uses the default shell, or the system one without a default', async () => {
    const open = vi.fn((id: string | null) => Promise.resolve(id));
    await expect(openLocalShell(null, 'zsh', open)).resolves.toBe('zsh');
    await expect(openLocalShell(null, '', open)).resolves.toBeNull();
  });

  it('still fails for a shell the pane names itself, and for other errors', async () => {
    await expect(openLocalShell('fish', 'zsh', notFound)).rejects.toMatchObject({
      code: 'pty.shell_not_found',
    });
    const busy = () => Promise.reject(new IpcError({ code: 'pty.spawn_failed', message: 'x' }));
    const open = vi.fn(busy);
    await expect(openLocalShell(null, 'zsh', open)).rejects.toMatchObject({
      code: 'pty.spawn_failed',
    });
    expect(open).toHaveBeenCalledTimes(1);
  });
});
