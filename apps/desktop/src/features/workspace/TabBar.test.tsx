import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionInfo } from '@jafari-nexus/shared-types';

import { setConfirmHandlerForTesting } from '../../app/confirm';
import { setCustomBindings } from '../../app/shortcuts';
import { useLayout } from '../../stores/layout';
import { useProfiles } from '../../stores/profiles';
import { useSessions } from '../../stores/sessions';
import {
  chooseMenuItem,
  lastMenu,
  menuLabels,
  resetMenus,
  shownMenus,
} from '../../test/nativeMenu';
import { useFiles } from '../../stores/files';
import type { LayoutState, Pane, SftpTab, TerminalTab } from './layout';
import { TabBar } from './TabBar';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));

const tab = (id: string, paneId: string, extra: Partial<TerminalTab> = {}): TerminalTab => ({
  id,
  kind: 'terminal',
  title: id.toUpperCase(),
  color: null,
  pinned: false,
  root: { type: 'leaf', paneId },
  activePane: paneId,
  ...extra,
});

const session = (id: string, over: Partial<SessionInfo>): SessionInfo => ({
  id,
  kind: { type: 'local', shellId: 'bash', shellName: 'Bash' },
  title: id,
  state: 'connected',
  exit: null,
  error: null,
  createdAt: 1,
  revision: 1,
  logging: null,
  ...over,
});

const SSH_KIND: SessionInfo['kind'] = {
  type: 'ssh',
  profileId: 'p1',
  profileName: 'web',
  host: 'web1',
  port: 22,
  username: 'deploy',
  viaJump: false,
};

const COLORS = [
  'Красный',
  'Оранжевый',
  'Зелёный',
  'Бирюзовый',
  'Голубой',
  'Синий',
  'Фиолетовый',
  'Розовый',
  'Серый',
];

/** a (pinned, not started) · b (local shell, active) · c (SSH, disconnected). */
function setup() {
  const panes: Record<string, Pane> = {
    pa: { id: 'pa', spec: { type: 'local', shellId: null }, sessionId: null },
    pb: { id: 'pb', spec: { type: 'local', shellId: null }, sessionId: 'sb' },
    pc: { id: 'pc', spec: { type: 'ssh', profileId: 'p1' }, sessionId: 'sc' },
  };
  const layout: LayoutState = {
    tabs: [tab('a', 'pa', { pinned: true }), tab('b', 'pb'), tab('c', 'pc')],
    activeTab: 'b',
    panes,
  };
  useLayout.setState({ layout, starting: {} });
  useSessions.setState({
    sessions: {
      sb: session('sb', {}),
      sc: session('sc', { kind: SSH_KIND, state: 'disconnected' }),
    },
    remoteTitles: {},
  });
  useProfiles.setState({ profiles: [{ id: 'p1', name: 'web' } as never] });
  render(<TabBar />);
}

const tabEl = (name: string) => screen.getByRole('tab', { name });

const EMPTY = { path: '', entries: [], selected: [], cursor: null, loading: false, error: null };

describe('tab bar', () => {
  beforeEach(() => {
    resetMenus();
    mockIPC((cmd) => (cmd === 'shells_list' || cmd === 'workspaces_list' ? [] : null));
  });
  afterEach(() => {
    setConfirmHandlerForTesting(null);
    setCustomBindings({});
  });

  it('has a context menu with what applies to the tab', async () => {
    setup();
    fireEvent.contextMenu(tabEl('B'));
    await waitFor(() =>
      expect(menuLabels()).toEqual([
        'Переименовать',
        'Закрепить',
        'Цвет ▸',
        '  ✓ Без цвета',
        ...COLORS.map((c) => `  ☐ ${c}`),
        '---',
        'Дублировать',
        'Записывать лог сессии…',
        'Активную панель — во вкладку ▸',
        '  «A»',
        '  «C»',
        '---',
        'Закрыть',
        'Закрыть другие',
        'Закрыть вкладки справа',
      ]),
    );

    resetMenus();
    fireEvent.contextMenu(tabEl('C'));
    await waitFor(() => expect(menuLabels()).toContain('Переподключить'));
    // Disconnected: no SFTP; last tab: nothing to its right.
    expect(menuLabels()).not.toContain('Открыть SFTP');
    expect(menuLabels()).not.toContain('Закрыть вкладки справа');

    resetMenus();
    fireEvent.contextMenu(tabEl('A'));
    await waitFor(() => expect(menuLabels()).toContain('Открепить'));
    expect(menuLabels()).toContain('Запустить');
    expect(menuLabels()).not.toContain('Записывать лог сессии…');
  });

  it('colours, pins and closes the others after confirming', async () => {
    setup();
    fireEvent.contextMenu(tabEl('B'));
    await waitFor(() => expect(lastMenu()).toBeDefined());
    chooseMenuItem('Цвет', 'Красный');
    await waitFor(() =>
      expect(useLayout.getState().layout.tabs.find((t) => t.id === 'b')?.color).toBe('#ef4444'),
    );

    resetMenus();
    fireEvent.contextMenu(tabEl('A'));
    await waitFor(() => expect(lastMenu()).toBeDefined());
    const asked: string[] = [];
    let answer = false;
    setConfirmHandlerForTesting((req) => {
      asked.push(req.title);
      return answer;
    });
    chooseMenuItem('Закрыть другие');
    await waitFor(() => expect(asked).toEqual(['Закрыть другие вкладки (2)?']));
    expect(useLayout.getState().layout.tabs).toHaveLength(3);
    answer = true;
    chooseMenuItem('Закрыть другие');
    // The pinned tab stays.
    await waitFor(() => expect(useLayout.getState().layout.tabs.map((t) => t.id)).toEqual(['a']));
  });

  it('moves focus with arrows/Home/End, activates with Enter, opens the menu with Shift+F10', async () => {
    setup();
    const b = tabEl('B');
    b.focus();
    fireEvent.keyDown(b, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabEl('C'));
    fireEvent.keyDown(tabEl('C'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabEl('A'));
    fireEvent.keyDown(tabEl('A'), { key: 'End' });
    expect(document.activeElement).toBe(tabEl('C'));
    fireEvent.keyDown(tabEl('C'), { key: 'Home' });
    expect(document.activeElement).toBe(tabEl('A'));
    // Focus alone does not switch tabs (manual activation).
    expect(useLayout.getState().layout.activeTab).toBe('b');
    fireEvent.keyDown(tabEl('A'), { key: 'Enter' });
    expect(useLayout.getState().layout.activeTab).toBe('a');

    fireEvent.keyDown(tabEl('C'), { key: 'F10', shiftKey: true });
    await waitFor(() => expect(menuLabels()).toContain('Переподключить'));
    // The WebView's echo of the key is swallowed: still one menu.
    fireEvent.contextMenu(tabEl('C'));
    await new Promise((r) => setTimeout(r, 0));
    expect(shownMenus).toHaveLength(1);
  });

  it('opens SFTP for a connected SSH tab in a tab next to it', async () => {
    setup();
    act(() =>
      useSessions.setState((s) => ({
        sessions: { ...s.sessions, sc: { ...s.sessions.sc!, state: 'connected' } },
      })),
    );
    fireEvent.contextMenu(tabEl('C'));
    await waitFor(() => expect(menuLabels()).toContain('Открыть SFTP'));
    chooseMenuItem('Открыть SFTP');
    await waitFor(() => expect(useLayout.getState().layout.tabs).toHaveLength(4));
    const { layout } = useLayout.getState();
    const sftp = layout.tabs[3]!;
    expect(sftp).toMatchObject({ kind: 'sftp', profileId: 'p1', sessionId: 'sc', title: null });
    expect(layout.activeTab).toBe(sftp.id);
    expect(tabEl('SFTP: web')).toHaveAttribute('aria-selected', 'true');

    // Asked again, the same session focuses that tab instead of adding one.
    useLayout.getState().activateTab('c');
    resetMenus();
    fireEvent.contextMenu(tabEl('C'));
    await waitFor(() => expect(menuLabels()).toContain('Открыть SFTP'));
    chooseMenuItem('Открыть SFTP');
    await waitFor(() => expect(useLayout.getState().layout.activeTab).toBe(sftp.id));
    expect(useLayout.getState().layout.tabs).toHaveLength(4);
  });

  it('an SFTP tab has its own menu; closing it closes the channel, not the session', async () => {
    const calls: string[] = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      return cmd === 'shells_list' || cmd === 'workspaces_list' ? [] : null;
    });
    setup();
    const sftp: SftpTab = {
      id: 'f',
      kind: 'sftp',
      title: null,
      color: null,
      pinned: false,
      profileId: 'p1',
      sessionId: 'sc',
    };
    act(() => {
      useLayout.setState((s) => ({ layout: { ...s.layout, tabs: [...s.layout.tabs, sftp] } }));
      useFiles.setState({
        views: {
          f: {
            sessionId: 'sc',
            browser: { id: 'b9', sessionId: 'sc', home: '/' },
            opening: false,
            disconnected: true,
            error: null,
            local: EMPTY,
            remote: EMPTY,
          },
        },
        transfers: {},
      });
    });
    fireEvent.contextMenu(tabEl('SFTP: web'));
    await waitFor(() =>
      expect(menuLabels()).toEqual([
        'Переименовать',
        'Закрепить',
        'Цвет ▸',
        '  ✓ Без цвета',
        ...COLORS.map((c) => `  ☐ ${c}`),
        '---',
        'Дублировать',
        'Переоткрыть SFTP',
        'Перейти к терминалу сервера',
        '---',
        'Закрыть',
        'Закрыть другие',
      ]),
    );
    chooseMenuItem('Перейти к терминалу сервера');
    await waitFor(() => expect(useLayout.getState().layout.activeTab).toBe('c'));

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть «SFTP: web»' }));
    await waitFor(() =>
      expect(useLayout.getState().layout.tabs.map((t) => t.id)).toEqual(['a', 'b', 'c']),
    );
    await waitFor(() => expect(calls).toContain('sftp_close'));
    expect(calls).not.toContain('session_close');
    expect(useFiles.getState().views.f).toBeUndefined();
    expect(useSessions.getState().sessions.sc).toBeDefined();
  });

  it('keeps the close button visible on the active tab and follows rebinding', async () => {
    setup();
    const closeB = screen.getByRole('button', { name: 'Закрыть «B»' });
    const closeC = screen.getByRole('button', { name: 'Закрыть «C»' });
    expect(closeB.className).toContain('opacity-100');
    expect(closeB.className).not.toMatch(/(^|\s)opacity-0/);
    expect(closeC.className).toMatch(/(^|\s)opacity-0/);
    expect(closeB).toHaveAttribute('title', 'Закрыть (Ctrl+Shift+W — панель)');
    act(() => setCustomBindings({ closePane: 'Ctrl+Alt+W' }));
    expect(closeB).toHaveAttribute('title', 'Закрыть (Ctrl+Alt+W — панель)');

    // The «…» button opens the same menu under itself.
    fireEvent.click(screen.getByRole('button', { name: 'Меню вкладки «B»' }));
    await waitFor(() => expect(menuLabels()[0]).toBe('Переименовать'));
    expect(lastMenu()?.at).toEqual({ x: 0, y: 0 });
    expect(useLayout.getState().layout.activeTab).toBe('b');
  });
});
