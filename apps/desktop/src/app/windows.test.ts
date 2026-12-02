import { emit } from '@tauri-apps/api/event';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import type { SessionInfo } from '@jafari-terminal/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTerm } from '../features/terminal/registry';
import * as L from '../features/workspace/layout';
import { autosaveNow, startAutosave, useLayout } from '../stores/layout';
import { useSessions } from '../stores/sessions';
import { useToasts } from '../stores/toasts';
import {
  droppedOutside,
  isPrimaryWindow,
  MAIN_FOCUSED_EVENT,
  MAIN_WINDOWS_EVENT,
  moveTabToNewWindow,
  openWindowContent,
  parseTransfer,
  receiveTab,
  resetWindowsForTesting,
  startWindows,
  TAB_MOVE_REQUEST_EVENT,
  useMainWindows,
  windowMenuLabel,
  type TabTransfer,
} from './windows';

const info = (id: string, over: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  kind: { type: 'local', shellId: 'bash', shellName: 'Bash' },
  title: 'bash',
  state: 'connected',
  exit: null,
  error: null,
  createdAt: 1,
  revision: 3,
  logging: null,
  ...over,
});

interface Call {
  cmd: string;
  args: Record<string, unknown>;
}

/** The shell: records calls; `live` sessions exist in the core; `primary` is the primary window. */
function shell(
  label: string,
  handlers: Record<string, (args: Record<string, unknown>) => unknown> = {},
) {
  const calls: Call[] = [];
  const live: SessionInfo[] = [];
  const windows = { primary: 'main' };
  mockWindows(label);
  mockIPC(
    (cmd, args) => {
      const a = (args ?? {}) as Record<string, unknown>;
      calls.push({ cmd, args: a });
      const h = handlers[cmd];
      if (h) return h(a);
      switch (cmd) {
        case 'sessions_list':
          return live;
        case 'session_open_local':
          return info('new-1');
        case 'app_main_windows':
          return [...new Set([windows.primary, 'main', label])].map((l) => ({
            label: l,
            title: 'Jafari Terminal',
            primary: l === windows.primary,
            current: l === label,
          }));
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
  return { calls, live, windows, cmds: () => calls.map((c) => c.cmd) };
}

/** A tab with two panes split side by side: s1 | s2. */
function twoPaneTransfer(over: Partial<TabTransfer> = {}): TabTransfer {
  return {
    v: 1,
    from: 'main',
    tab: {
      title: 'deploy',
      color: null,
      pinned: false,
      root: {
        type: 'split',
        direction: 'row',
        sizes: [0.5, 0.5],
        children: [
          { type: 'leaf', spec: { type: 'local', shellId: null } },
          { type: 'leaf', spec: { type: 'local', shellId: null } },
        ],
      },
      activePane: 1,
    },
    panes: [
      {
        info: info('s1'),
        screen: 'hello\r\n$ ',
        cols: 40,
        rows: 10,
        alt: false,
        title: 'user@host',
      },
      { info: info('s2'), screen: '', cols: 40, rows: 10, alt: true, title: null },
    ],
    ...over,
  };
}

beforeEach(() => {
  resetWindowsForTesting();
  useLayout.setState({ layout: L.EMPTY, starting: {}, restored: false });
  useSessions.setState({ sessions: {}, remoteTitles: {} });
  useToasts.setState({ toasts: [] });
});
afterEach(() => {
  for (const id of ['s1', 's2', 'sb', 'new-1']) getTerm(id)?.dispose();
  vi.useRealTimers();
});

describe('a tab that moves between windows', () => {
  it('reads back only what it wrote', () => {
    const t = twoPaneTransfer();
    expect(parseTransfer(JSON.stringify(t))).toEqual(t);
    expect(parseTransfer('{"v":2,"from":"main","tab":{},"panes":[]}')).toBeNull();
    expect(parseTransfer('not json')).toBeNull();
    expect(parseTransfer('null')).toBeNull();
    // A pane without a usable session waits instead of breaking the tab.
    const odd = JSON.stringify({ ...t, panes: [{ info: {} }, t.panes[1]] });
    expect(parseTransfer(odd)!.panes[0]).toBeNull();
  });

  it('arrives with its screens and the same sessions, held output first', async () => {
    const s = shell('main-2');
    s.live.push(info('s1', { revision: 5, title: 'vim' }), info('s2'));
    expect(await receiveTab(JSON.stringify(twoPaneTransfer()))).toBe(true);

    const adopted = s.calls.filter((c) => c.cmd === 'app_session_adopt');
    expect(adopted.map((c) => c.args.id)).toEqual(['s1', 's2']);
    // A full-screen program is nudged to redraw (one row less, then the pane's size).
    expect(s.calls.find((c) => c.cmd === 'session_resize')?.args).toEqual({
      id: 's2',
      cols: 40,
      rows: 9,
    });
    const { layout } = useLayout.getState();
    const tab = L.activeTab(layout);
    expect(L.isTerminal(tab) && tab.title).toBe('deploy');
    const panes = L.isTerminal(tab) ? L.leaves(tab.root).map((p) => layout.panes[p]!) : [];
    expect(panes.map((p) => p.sessionId)).toEqual(['s1', 's2']);
    expect(L.isTerminal(tab) && tab.activePane).toBe(panes[1]!.id);
    // The copied screen and the shell's title came along; the state is fresh.
    const term = getTerm('s1')!.term;
    expect(term.cols).toBe(40);
    await new Promise<void>((r) => term.write('', r));
    expect(term.buffer.active.getLine(0)!.translateToString(true)).toBe('hello');
    expect(useSessions.getState().remoteTitles.s1).toBe('user@host');
    expect(useSessions.getState().sessions.s1!.revision).toBe(5);
  });

  it('a session that ended on the way leaves its pane waiting', async () => {
    const s = shell('main-2', {
      app_session_adopt: (a) => {
        if (a.id === 's2') throw { code: 'not_found', message: 'no session' };
        return null;
      },
    });
    s.live.push(info('s1'));
    await receiveTab(JSON.stringify(twoPaneTransfer()));
    const { layout } = useLayout.getState();
    expect(Object.values(layout.panes).map((p) => p.sessionId)).toEqual(['s1', null]);
    expect(useSessions.getState().sessions.s2).toBeUndefined();
    expect(getTerm('s2')).toBeUndefined();
  });

  it('a new window opens with its tab, or with one local terminal', async () => {
    const payload = JSON.stringify(twoPaneTransfer());
    let s = shell('main-2', { app_take_window_payload: () => payload });
    s.live.push(info('s1'), info('s2'));
    await openWindowContent();
    expect(s.cmds()).toContain('app_session_adopt');
    expect(s.cmds()).not.toContain('session_open_local');
    // Once per page.
    await openWindowContent();
    expect(s.cmds().filter((c) => c === 'app_take_window_payload')).toHaveLength(1);

    resetWindowsForTesting();
    useLayout.setState({ layout: L.EMPTY });
    s = shell('main-3');
    await openWindowContent();
    expect(s.cmds()).toContain('session_open_local');
    expect(useLayout.getState().layout.tabs).toHaveLength(1);
  });

  it('leaves the source window without closing the sessions; a failed move keeps the tab', async () => {
    const s = shell('main', {
      app_new_window: () => {
        throw { code: 'internal', message: 'cannot open the window' };
      },
    });
    let layout = L.addTab(L.EMPTY, {
      id: 'pa',
      spec: { type: 'local', shellId: null },
      sessionId: 'sa',
    });
    layout = L.addTab(layout, {
      id: 'pb',
      spec: { type: 'local', shellId: null },
      sessionId: 'sb',
    });
    useLayout.setState({ layout });
    useSessions.setState({ sessions: { sa: info('sa'), sb: info('sb') } });
    const tabId = layout.activeTab!;

    expect(await moveTabToNewWindow(tabId)).toBe(false);
    expect(useLayout.getState().layout.tabs).toHaveLength(2);
    // Output was held, then attached here again.
    expect(s.cmds().filter((c) => c.startsWith('app_'))).toEqual([
      'app_tab_detach',
      'app_new_window',
    ]);
    expect(useToasts.getState().toasts.map((t) => t.kind)).toEqual(['error']);

    // Now it works: the tab goes, its session is let go here but not closed.
    mockIPC((cmd) => (cmd === 'app_new_window' ? 'main-2' : null));
    expect(await moveTabToNewWindow(tabId)).toBe(true);
    expect(useLayout.getState().layout.tabs.map((t) => t.id)).not.toContain(tabId);
    expect(useSessions.getState().sessions.sb).toBeUndefined();
    expect(useSessions.getState().sessions.sa).toBeDefined();
    expect(s.cmds()).not.toContain('session_close');
  });

  it('does not take the only tab into a new window', async () => {
    const s = shell('main');
    const layout = L.addTab(L.EMPTY, {
      id: 'pa',
      spec: { type: 'local', shellId: null },
      sessionId: 'sa',
    });
    useLayout.setState({ layout });
    const { canMoveToNewWindow } = await import('./windows');
    expect(canMoveToNewWindow(layout.activeTab!)).toBe(false);
    expect(s.cmds()).toEqual([]);
  });
});

describe('several windows', () => {
  const stops: (() => void)[] = [];
  afterEach(() => stops.splice(0).forEach((f) => f()));

  it('only the primary window autosaves; the next one takes over at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = shell('main-2');
    stops.push(startAutosave(isPrimaryWindow), startWindows());
    const layout = L.addTab(L.EMPTY, {
      id: 'p1',
      spec: { type: 'local', shellId: null },
      sessionId: null,
    });
    useLayout.setState({ layout, restored: true });
    vi.advanceTimersByTime(2000);
    expect(s.cmds()).not.toContain('workspace_autosave_put');

    // `main` closed: the shell names main-2 the primary window.
    s.windows.primary = 'main-2';
    await emit(MAIN_WINDOWS_EVENT, { primary: 'main-2', windows: ['main-2'] });
    expect(isPrimaryWindow()).toBe(true);
    vi.advanceTimersByTime(10);
    const put = s.calls.filter((c) => c.cmd === 'workspace_autosave_put');
    expect(put).toHaveLength(1);
    expect((put[0]!.args.layout as { tabs: unknown[] }).tabs).toHaveLength(1);
    autosaveNow(); // nothing new: not saved twice
    vi.advanceTimersByTime(10);
    expect(s.calls.filter((c) => c.cmd === 'workspace_autosave_put')).toHaveLength(1);
  });

  it('reports the sessions this window shows, each change once', async () => {
    const s = shell('main-2');
    stops.push(startWindows());
    useSessions.setState({ sessions: { b: info('b'), a: info('a') } });
    useSessions.setState({ remoteTitles: { a: 'x' } }); // same sessions
    useSessions.setState({ sessions: { a: info('a') } });
    const reports = s.calls.filter((c) => c.cmd === 'app_window_sessions').map((c) => c.args.ids);
    expect(reports).toEqual([[], ['a', 'b'], ['a']]);
  });

  it('the macOS menu bar follows the main window in front', async () => {
    shell('main-2');
    stops.push(startWindows());
    expect(useMainWindows.getState().menuOwner).toBe(true);
    await emit(MAIN_FOCUSED_EVENT, 'main');
    expect(useMainWindows.getState().menuOwner).toBe(false);
    await emit(MAIN_FOCUSED_EVENT, 'main-2');
    expect(useMainWindows.getState().menuOwner).toBe(true);
  });

  it('gives a tab to the window it was dropped on when that window asks', async () => {
    const s = shell('main', { app_send_tab: () => null });
    let layout = L.addTab(L.EMPTY, {
      id: 'pa',
      spec: { type: 'local', shellId: null },
      sessionId: 'sa',
    });
    layout = L.addTab(layout, {
      id: 'pb',
      spec: { type: 'local', shellId: null },
      sessionId: 'sb',
    });
    useLayout.setState({ layout });
    useSessions.setState({ sessions: { sa: info('sa'), sb: info('sb') } });
    stops.push(startWindows());
    const tabId = layout.tabs[1]!.id;
    // Meant for another window: ignored.
    await emit(TAB_MOVE_REQUEST_EVENT, { label: 'main-5', tab: tabId, to: 'main-2', index: 0 });
    await emit(TAB_MOVE_REQUEST_EVENT, { label: 'main', tab: tabId, to: 'main-2', index: 0 });
    await vi.waitFor(() => expect(useLayout.getState().layout.tabs).toHaveLength(1));
    const send = s.calls.filter((c) => c.cmd === 'app_send_tab');
    expect(send).toHaveLength(1);
    expect(send[0]!.args.to).toBe('main-2');
    const payload = (send[0]!.args.tab as { payload: string }).payload;
    expect(parseTransfer(payload)!.at).toBe(0);
  });

  it('names windows by title, numbered when two read the same', () => {
    const others = [
      { label: 'main', title: 'Jafari Terminal' },
      { label: 'main-4', title: '' },
      { label: 'main-5', title: 'prod-db' },
    ];
    expect(others.map((w) => windowMenuLabel(w, others))).toEqual([
      'Jafari Terminal (1)',
      'Jafari Terminal (4)',
      'prod-db',
    ]);
  });

  it('a drag ends outside when it left the window or ended past an edge', () => {
    const view = { innerWidth: 800, innerHeight: 600 };
    expect(droppedOutside({ clientX: 100, clientY: 100 }, false, view)).toBe(false);
    expect(droppedOutside({ clientX: 100, clientY: 100 }, true, view)).toBe(true);
    expect(droppedOutside({ clientX: -5, clientY: 100 }, false, view)).toBe(true);
    expect(droppedOutside({ clientX: 100, clientY: 600 }, false, view)).toBe(true);
    // WebKitGTK may report 0,0: not taken as outside by itself.
    expect(droppedOutside({ clientX: 0, clientY: 0 }, false, view)).toBe(false);
  });
});
