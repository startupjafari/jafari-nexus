import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { mockIPC } from '@tauri-apps/api/mocks';
import type { SessionInfo, TransferInfo, TunnelStatus } from '@jafari-terminal/shared-types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addSftpTab, addTab, EMPTY, type LayoutState } from '../features/workspace/layout';
import { useBroadcast } from '../stores/broadcast';
import { useFiles } from '../stores/files';
import { useLayout } from '../stores/layout';
import { useSessions } from '../stores/sessions';
import { useTunnels } from '../stores/tunnels';
import { useUi } from '../stores/ui';
import { activeTabSession, sessionLabel, StatusBar, transfersSummary } from './StatusBar';
import { useStatusBar } from './statusBarStore';

function ssh(id: string, over: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id,
    kind: {
      type: 'ssh',
      profileId: 'p1',
      profileName: 'prod',
      host: 'web.example',
      port: 22,
      username: 'deploy',
      viaJump: false,
    },
    title: 'prod',
    state: 'connected',
    exit: null,
    error: null,
    createdAt: 0,
    revision: 1,
    logging: null,
    ...over,
  };
}

function transfer(id: string, over: Partial<TransferInfo> = {}): TransferInfo {
  return {
    id,
    browserId: 'b1',
    direction: 'upload',
    localPath: `/tmp/${id}`,
    remotePath: `/srv/${id}`,
    size: 100,
    transferred: 50,
    state: 'running',
    policy: 'ask',
    error: null,
    errorCode: null,
    bytesPerSec: 0,
    attempts: 1,
    ...over,
  } as TransferInfo;
}

const running = (id: string): TunnelStatus =>
  ({ id, state: 'running', listening: '127.0.0.1:1', error: null, revision: 1 }) as TunnelStatus;

/** A layout with one terminal tab whose pane shows `sessionId`. */
function withSession(sessionId: string | null): LayoutState {
  return addTab(EMPTY, { id: 'pane1', spec: { type: 'local', shellId: null }, sessionId });
}

describe('status bar', () => {
  beforeEach(() => {
    // Tunnels are already known: the bar does not ask the core.
    mockIPC(() => []);
    useStatusBar.setState({ visible: true });
    useLayout.setState({ layout: EMPTY });
    useSessions.setState({ sessions: {} });
    useTunnels.setState({ tunnels: [{ id: 't0' } as never], statuses: {} });
    useFiles.setState({ transfers: {}, views: {}, transfersOpen: false });
    useBroadcast.setState({ ids: [], picking: false });
    useUi.setState({ view: 'terminals' });
  });
  afterEach(() => useStatusBar.setState({ visible: true }));

  it('is not rendered while hidden', () => {
    useStatusBar.setState({ visible: false });
    render(<StatusBar />);
    expect(screen.queryByRole('contentinfo')).toBeNull();
    act(() => useStatusBar.getState().toggle());
    expect(screen.getByRole('contentinfo', { name: 'Строка состояния' })).toBeInTheDocument();
  });

  it('names the active session with its state, or says there is none', () => {
    render(<StatusBar />);
    const bar = screen.getByRole('contentinfo', { name: 'Строка состояния' });
    expect(bar).toHaveTextContent('Нет активной сессии');
    act(() => {
      useSessions.setState({ sessions: { s1: ssh('s1', { state: 'reconnecting' }) } });
      useLayout.setState({ layout: withSession('s1') });
    });
    expect(bar).toHaveTextContent('deploy@web.example');
    expect(bar).toHaveTextContent('переподключение…');
    expect(bar).not.toHaveTextContent('REC');
    act(() => useSessions.setState({ sessions: { s1: ssh('s1', { logging: 'prod-2026.log' }) } }));
    expect(within(bar).getByTitle('Запись журнала: prod-2026.log')).toHaveTextContent('REC');
  });

  it('counts running tunnels and opens them', () => {
    useTunnels.setState({
      statuses: { a: running('a'), b: running('b'), c: { ...running('c'), state: 'stopped' } },
    });
    render(<StatusBar />);
    fireEvent.click(screen.getByRole('button', { name: /Туннели: 2/ }));
    expect(useUi.getState().view).toBe('tunnels');
  });

  it('sums transfers in progress and brings their SFTP tab forward', () => {
    let layout = withSession(null);
    layout = addSftpTab(layout, { profileId: 'p1', sessionId: 's1' }, { id: 'sftp1' });
    layout = { ...layout, activeTab: layout.tabs[0]!.id };
    useLayout.setState({ layout });
    useFiles.setState({
      transfers: {
        x: transfer('x', { size: 100, transferred: 80 }),
        y: transfer('y', { size: 300, transferred: 150, state: 'queued' }),
        z: transfer('z', { state: 'done' }),
      },
      views: { sftp1: { browser: { id: 'b1' } } as never },
    });
    useUi.setState({ view: 'servers' });
    render(<StatusBar />);
    const button = screen.getByRole('button', { name: /Передачи: 2/ });
    // (80 + 150) of (100 + 300) bytes.
    expect(button.textContent).toBe('Передачи: 2 · 57\u00a0%');
    fireEvent.click(button);
    // The SFTP tab carrying them comes forward with its queue unfolded.
    expect(useLayout.getState().layout.activeTab).toBe('sftp1');
    expect(useUi.getState().view).toBe('terminals');
    expect(useFiles.getState().transfersOpen).toBe(true);
  });

  it('shows Broadcast while it is on; a click opens the session picker', () => {
    useBroadcast.setState({ ids: ['s1', 's2'] });
    render(<StatusBar />);
    fireEvent.click(screen.getByRole('button', { name: /BROADCAST/ }));
    expect(useBroadcast.getState().picking).toBe(true);
  });

  it('asks the core for tunnel states once when it knows none', async () => {
    const calls: string[] = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      return cmd === 'tunnel_statuses' ? [running('a')] : [];
    });
    useTunnels.setState({ tunnels: [], statuses: {} });
    render(<StatusBar />);
    expect(await screen.findByRole('button', { name: /Туннели: 1/ })).toBeInTheDocument();
    expect(calls.sort()).toEqual(['tunnel_statuses', 'tunnels_list']);
  });
});

describe('status bar texts', () => {
  it('user@host off port 22, the shell name for a local terminal', () => {
    expect(sessionLabel(ssh('a'))).toBe('deploy@web.example');
    const k = ssh('a').kind;
    expect(sessionLabel(ssh('a', { kind: { ...k, port: 2222 } as SessionInfo['kind'] }))).toBe(
      'deploy@web.example:2222',
    );
    expect(
      sessionLabel(ssh('a', { kind: { type: 'local', shellId: 'zsh', shellName: 'Zsh' } })),
    ).toBe('Zsh');
  });

  it('summarises only transfers in progress', () => {
    expect(transfersSummary({})).toBeNull();
    expect(transfersSummary({ a: transfer('a', { state: 'failed' }) })).toBeNull();
    expect(transfersSummary({ a: transfer('a', { size: 0, transferred: 0 }) })).toEqual({
      count: 1,
      percent: null,
    });
  });

  it('an SFTP tab shows the session it rides on', () => {
    const layout = addSftpTab(EMPTY, { profileId: 'p1', sessionId: 's7' }, { id: 't' });
    expect(activeTabSession({ ...layout, activeTab: 't' })).toBe('s7');
    expect(activeTabSession(withSession('s3'))).toBe('s3');
    expect(activeTabSession(EMPTY)).toBeNull();
  });
});
