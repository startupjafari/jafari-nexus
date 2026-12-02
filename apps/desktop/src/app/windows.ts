import { Channel } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import type { SessionInfo, TabLayout } from '@jafari-terminal/shared-types';
import { create } from 'zustand';

import { reportToCore } from '../boot';
import { getTerm, writeFrame } from '../features/terminal/registry';
import * as L from '../features/workspace/layout';
import { flushed, serializeScreen } from '../features/workspace/screen';
import { api, call } from '../ipc/api';
import { describeError } from '../ipc/errors';
import { activeTransfers, useFiles } from '../stores/files';
import { autosaveNow, useLayout } from '../stores/layout';
import { adoptSession, useSessions } from '../stores/sessions';
import { toast } from '../stores/toasts';
import { useUi } from '../stores/ui';
import { confirmDestructive } from './confirm';
import { currentTheme } from './theme';
import { APP_NAME } from './windowTitle';

/**
 * Several main windows (Phase 5, task 20; the shell side is
 * `src-tauri/src/main_windows.rs`).
 *
 * - «Новое окно» (`newWindow`) opens `main-2`, `main-3`… with one local
 *   terminal. Every window runs this bundle with its own stores: tabs, the
 *   macOS menu bar, the title and the close question are per window.
 * - A terminal tab moves into a window of its own («Переместить в новое
 *   окно», or dragged out of the tab bar and dropped outside the window) or
 *   into another open window («Переместить в окно ▸», or dropped on that
 *   window's tab bar). Its shells and SSH connections keep running: the
 *   shell holds their output (`app_tab_detach`), this window copies each
 *   terminal's screen (`screen.ts`), the receiving window shows the copy
 *   and attaches to the same sessions (`app_session_adopt`, held output
 *   first). SFTP tabs stay in their window: they ride on its SSH sessions.
 * - Autosave: only the primary window (the lowest-numbered one open, `main`
 *   while it is there) writes the `autosave` workspace; when it closes, the
 *   next window takes over and saves its tabs at once. Other windows are not
 *   saved and do not come back on the next start.
 * - Closing a window that is not the last ends the sessions it shows (each
 *   window reports them, `app_window_sessions`); «Выход» asks once for every
 *   window (`closeGuard.ts`).
 */

/** Must match `MAIN_WINDOWS_EVENT` in main_windows.rs. */
export const MAIN_WINDOWS_EVENT = 'jafari-terminal://main-windows';
/** Must match `MAIN_FOCUSED_EVENT` in main_windows.rs. */
export const MAIN_FOCUSED_EVENT = 'jafari-terminal://main-focused';
/** Must match `TAB_INCOMING_EVENT` in main_windows.rs. */
export const TAB_INCOMING_EVENT = 'jafari-terminal://tab-incoming';
/** Window to window: «move your tab `tab` to me» (a tab dropped on my tab bar). */
export const TAB_MOVE_REQUEST_EVENT = 'jafari-terminal://tab-move-request';
/**
 * Drag data of a tab. Only Jafari Terminal windows read it: a tab dropped on another
 * application is not text there.
 */
export const TAB_DRAG_TYPE = 'application/x-jafari-terminal-tab';

/** This window's label (`main`, `main-2`…); `main` outside Tauri. */
export function currentLabel(): string {
  try {
    return getCurrentWebviewWindow().label;
  } catch {
    return 'main';
  }
}

/** The first window of a run (it restores the previous tabs). */
export const isFirstWindow = () => currentLabel() === 'main';

export interface OtherWindow {
  label: string;
  title: string;
}

interface MainWindowsState {
  /** The window that autosaves. */
  primary: string;
  /** Main windows open, lowest number first. */
  windows: string[];
  /** The others, with their titles («Переместить в окно»). */
  others: OtherWindow[];
  /** This window drives the macOS menu bar: the last main window focused. */
  menuOwner: boolean;
}

export const useMainWindows = create<MainWindowsState>(() => ({
  primary: 'main',
  windows: ['main'],
  others: [],
  menuOwner: true,
}));

/** This window autosaves its tabs (see the module comment). */
export function isPrimaryWindow(): boolean {
  return useMainWindows.getState().primary === currentLabel();
}

interface MainWindowInfo {
  label: string;
  title: string;
  primary: boolean;
  current: boolean;
}

function setWindows(primary: string, windows: string[], others?: OtherWindow[]) {
  const was = isPrimaryWindow();
  useMainWindows.setState((s) => ({ primary, windows, others: others ?? s.others }));
  // The primary window closed: this one saves its tabs from now on.
  if (!was && isPrimaryWindow()) autosaveNow();
}

/** Reads the open main windows and their titles from the shell. */
export async function refreshWindows(): Promise<void> {
  try {
    const list = await call<MainWindowInfo[]>('app_main_windows');
    const primary = list.find((w) => w.primary)?.label;
    if (!primary) return;
    setWindows(
      primary,
      list.map((w) => w.label),
      list.filter((w) => !w.current).map(({ label, title }) => ({ label, title })),
    );
  } catch (e) {
    reportToCore('warn', `main windows: ${describeError(e)}`);
  }
}

/** «Окно» names in menus: the title, numbered when two read the same. */
export function windowMenuLabel(w: OtherWindow, all: readonly OtherWindow[]): string {
  const title = w.title.trim() || APP_NAME;
  const same = all.filter((o) => (o.title.trim() || APP_NAME) === title).length;
  if (same < 2) return title;
  const n = w.label === 'main' ? 1 : Number(w.label.slice('main-'.length));
  return `${title} (${n})`;
}

/** «Новое окно»: another main window with one local terminal. */
export async function openNewWindow(): Promise<void> {
  try {
    await call<string>('app_new_window', {
      tab: null,
      atCursor: false,
      dark: currentTheme() === 'dark',
    });
  } catch (e) {
    toast.error(`Не удалось открыть окно: ${describeError(e)}`);
  }
}

// ---- moving a tab ----------------------------------------------------------------

/** A terminal pane's session on the move. */
interface PaneSession {
  info: SessionInfo;
  /** `screen.ts` output for a fresh terminal of `cols`×`rows`. */
  screen: string;
  cols: number;
  rows: number;
  /** A full-screen program runs: nudge it to redraw at the new size. */
  alt: boolean;
  /** The shell's own title (OSC 0/2). */
  title: string | null;
}

/** What travels between windows (opaque to the shell). */
export interface TabTransfer {
  v: 1;
  /** The window it came from. */
  from: string;
  tab: TabLayout;
  /** One per pane, depth-first leaf order; `null`: no session to take over. */
  panes: (PaneSession | null)[];
  /** Where to put it in the receiving tab bar (a drop); the end if absent. */
  at?: number;
}

/** A transfer read back, or null when it is not one (version, shape). */
export function parseTransfer(json: string): TabTransfer | null {
  try {
    const t = JSON.parse(json) as Partial<TabTransfer> | null;
    if (!t || t.v !== 1 || typeof t.from !== 'string' || !t.tab || !Array.isArray(t.panes))
      return null;
    if (typeof t.tab.root !== 'object' || t.tab.root === null) return null;
    const panes = t.panes.map((p) =>
      p && typeof p.info?.id === 'string' && typeof p.screen === 'string' ? p : null,
    );
    return { ...(t as TabTransfer), panes };
  } catch {
    return null;
  }
}

/** Output still on its way to this window when holding started. */
const SETTLE_MS = 50;

/** A Channel for binary session output. */
function outputChannel(onFrame: (frame: ArrayBuffer) => void): Channel<ArrayBuffer> {
  const ch = new Channel<ArrayBuffer>();
  ch.onmessage = onFrame;
  return ch;
}

/** Attaches this window to a session again (a move that failed). */
async function reattach(ids: readonly string[]) {
  await Promise.all(
    ids.map(async (id) => {
      const handle = getTerm(id);
      if (!handle) return;
      const ack = (n: number) => void api.streamAck(id, n).catch(() => {});
      await call('app_session_adopt', {
        id,
        onOutput: outputChannel((frame) => {
          if (getTerm(id) === handle) writeFrame(handle, frame, ack);
        }),
      }).catch(() => {});
    }),
  );
}

/**
 * SFTP tabs here that ride on the tab's sessions lose their channel when it
 * moves; with transfers running, ask first.
 */
async function sftpAllowsMove(ids: readonly string[]): Promise<boolean> {
  const { layout } = useLayout.getState();
  const files = useFiles.getState();
  const running = layout.tabs
    .filter((t) => t.kind === 'sftp' && t.sessionId !== null && ids.includes(t.sessionId))
    .reduce(
      (n, t) => n + activeTransfers(files.transfers, files.views[t.id]?.browser?.id).length,
      0,
    );
  if (running === 0) return true;
  return confirmDestructive({
    title: 'Перенести вкладку?',
    message: `Передачи SFTP по этой сессии (${running}) будут отменены. Вкладка SFTP останется в этом окне и будет ждать подключения.`,
    action: 'Перенести',
  }).catch((e: unknown) => {
    toast.error(describeError(e));
    return false;
  });
}

/**
 * The tab in travelling form, its sessions held by the shell and its
 * screens copied; null when it cannot move (not a terminal tab, a session
 * still starting). On a failure the sessions are attached here again.
 */
async function packTab(
  tabId: string,
  at?: number,
): Promise<{ transfer: TabTransfer; sessions: string[] } | null> {
  const { layout, starting } = useLayout.getState();
  const tab = layout.tabs.find((t) => t.id === tabId);
  const exported = L.exportTab(layout, tabId);
  if (!L.isTerminal(tab) || !exported) return null;
  if (L.leaves(tab.root).some((p) => starting[p])) {
    toast.info('Сессия во вкладке ещё запускается — перенесите её чуть позже');
    return null;
  }
  const known = useSessions.getState().sessions;
  const ids = exported.sessions.filter((id): id is string => !!id && !!known[id]);
  if (!(await sftpAllowsMove(ids))) return null;
  try {
    await call('app_tab_detach', {
      sessions: ids.map((id) => {
        const term = getTerm(id)?.term;
        return { id, cols: term?.cols ?? null, rows: term?.rows ?? null };
      }),
    });
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    const panes = await Promise.all(
      exported.sessions.map(async (id): Promise<PaneSession | null> => {
        const info = id ? useSessions.getState().sessions[id] : undefined;
        if (!id || !info) return null;
        const handle = getTerm(id);
        let screen = { data: '', cols: 100, rows: 30, alt: false };
        if (handle) {
          await flushed(handle.term);
          screen = serializeScreen(handle.term);
        }
        return {
          info,
          screen: screen.data,
          cols: screen.cols,
          rows: screen.rows,
          alt: screen.alt,
          title: useSessions.getState().remoteTitles[id] ?? null,
        };
      }),
    );
    const transfer: TabTransfer = {
      v: 1,
      from: currentLabel(),
      tab: exported.tab,
      panes,
      ...(at === undefined ? {} : { at }),
    };
    return { transfer, sessions: ids };
  } catch (e) {
    await reattach(ids);
    toast.error(`Не удалось перенести вкладку: ${describeError(e)}`);
    return null;
  }
}

let moving = false;

async function moveTab(
  tabId: string,
  at: number | undefined,
  send: (tab: { payload: string; sessions: string[] }) => Promise<unknown>,
): Promise<boolean> {
  if (moving) return false;
  moving = true;
  try {
    const packed = await packTab(tabId, at);
    if (!packed) return false;
    try {
      await send({ payload: JSON.stringify(packed.transfer), sessions: packed.sessions });
    } catch (e) {
      await reattach(packed.sessions);
      toast.error(`Не удалось перенести вкладку: ${describeError(e)}`);
      return false;
    }
    useLayout.getState().detachTab(tabId);
    return true;
  } finally {
    moving = false;
  }
}

/** Whether a tab can go to a window of its own (a terminal tab, not the only one). */
export function canMoveToNewWindow(tabId: string): boolean {
  const { tabs } = useLayout.getState().layout;
  return tabs.length > 1 && L.isTerminal(tabs.find((t) => t.id === tabId));
}

/** «Переместить в новое окно» (`atCursor`: dropped outside the window). */
export function moveTabToNewWindow(tabId: string, opts: { atCursor?: boolean } = {}) {
  return moveTab(tabId, undefined, (tab) =>
    call<string>('app_new_window', {
      tab,
      atCursor: opts.atCursor ?? false,
      dark: currentTheme() === 'dark',
    }),
  );
}

/** «Переместить в окно ▸ …», or a drop on that window's tab bar at `index`. */
export function moveTabToWindow(tabId: string, to: string, index?: number) {
  return moveTab(tabId, index, (tab) => call('app_send_tab', { to, tab }));
}

/**
 * Shows a tab that moved here: each session's screen, then its live output.
 * A session that ended on the way leaves its pane waiting (as a restored
 * workspace does).
 */
export async function receiveTab(payload: string): Promise<boolean> {
  const transfer = parseTransfer(payload);
  if (!transfer) {
    toast.error('Не удалось принять вкладку из другого окна');
    return false;
  }
  const sessions: (string | null)[] = [];
  for (const pane of transfer.panes) {
    if (!pane) {
      sessions.push(null);
      continue;
    }
    const { id } = pane.info;
    const ok = await adoptSession(
      pane.info,
      { data: pane.screen, cols: pane.cols, rows: pane.rows, title: pane.title },
      (onOutput) => call('app_session_adopt', { id, onOutput: outputChannel(onOutput) }),
    );
    sessions.push(ok ? id : null);
    // A full-screen program redraws on a size change (SIGWINCH): one row
    // less now, the real size once the pane is laid out.
    if (ok && pane.alt)
      await api.sessionResize(id, pane.cols, Math.max(1, pane.rows - 1)).catch(() => {});
  }
  useUi.getState().setView('terminals');
  return useLayout.getState().insertTab({ tab: transfer.tab, sessions }, transfer.at) !== null;
}

let contentStarted = false;

/**
 * A window other than the first: the tab it was opened for, or one local
 * terminal («Новое окно»). Once per page.
 */
export async function openWindowContent(): Promise<void> {
  if (contentStarted) return;
  contentStarted = true;
  let payload: string | null = null;
  try {
    payload = await call<string | null>('app_take_window_payload');
  } catch (e) {
    reportToCore('warn', `window payload: ${describeError(e)}`);
  }
  if (payload && (await receiveTab(payload))) return;
  await useLayout.getState().newTab({ type: 'local', shellId: null });
}

/** Tests only. */
export function resetWindowsForTesting() {
  contentStarted = false;
  moving = false;
  useMainWindows.setState({ primary: 'main', windows: ['main'], others: [], menuOwner: true });
}

// ---- drag and drop between windows ---------------------------------------------

export interface DraggedTab {
  window: string;
  tab: string;
}

/** The drag data for one of this window's tabs. */
export function tabDragData(tabId: string): string {
  return JSON.stringify({ window: currentLabel(), tab: tabId } satisfies DraggedTab);
}

/** A tab dragged from another Jafari Terminal window (readable on `drop` only). */
export function draggedTab(data: DataTransfer | null): DraggedTab | null {
  try {
    const raw = data?.getData(TAB_DRAG_TYPE);
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<DraggedTab>;
    return typeof d.window === 'string' && typeof d.tab === 'string'
      ? { window: d.window, tab: d.tab }
      : null;
  } catch {
    return null;
  }
}

/** A Jafari Terminal tab is being dragged over (types are readable during `dragover`). */
export function carriesTab(data: DataTransfer | null): boolean {
  return !!data && Array.from(data.types).includes(TAB_DRAG_TYPE);
}

/** Asks the window a dropped tab came from to move it here, at `index`. */
export async function requestTab(from: DraggedTab, index?: number): Promise<void> {
  if (from.window === currentLabel()) return;
  try {
    await emitTo(from.window, TAB_MOVE_REQUEST_EVENT, {
      label: from.window,
      tab: from.tab,
      to: currentLabel(),
      ...(index === undefined ? {} : { index }),
    });
  } catch (e) {
    toast.error(`Не удалось перенести вкладку: ${describeError(e)}`);
  }
}

/**
 * Watches a tab drag for the pointer leaving the window: the document's
 * `dragleave` at (or past) an edge, with no `dragover` after it. WebKit does
 * not always give `dragend` coordinates outside the window.
 */
export function watchDragOut(view: Window = window): { left: () => boolean; stop: () => void } {
  let left = false;
  const edge = 3;
  const onLeave = (e: DragEvent) => {
    if (e.relatedTarget) return;
    left =
      e.clientX <= edge ||
      e.clientY <= edge ||
      e.clientX >= view.innerWidth - edge ||
      e.clientY >= view.innerHeight - edge;
  };
  const onOver = () => {
    left = false;
  };
  view.document.addEventListener('dragleave', onLeave);
  view.document.addEventListener('dragover', onOver);
  return {
    left: () => left,
    stop: () => {
      view.document.removeEventListener('dragleave', onLeave);
      view.document.removeEventListener('dragover', onOver);
    },
  };
}

/** A drag ended outside this window (nothing took the drop). */
export function droppedOutside(
  e: Pick<DragEvent, 'clientX' | 'clientY'>,
  leftWindow: boolean,
  view: Pick<Window, 'innerWidth' | 'innerHeight'> = window,
): boolean {
  return (
    leftWindow ||
    e.clientX < 0 ||
    e.clientY < 0 ||
    e.clientX >= view.innerWidth ||
    e.clientY >= view.innerHeight
  );
}

// ---- running ---------------------------------------------------------------------

interface MoveRequest {
  label: string;
  tab: string;
  to: string;
  index?: number;
}

/**
 * Wires this window into the others: the list of windows and which one is
 * primary, the macOS menu bar owner, tabs arriving and tabs asked for, and
 * the sessions it shows (reported to the shell). Returns the stop function.
 */
export function startWindows(): () => void {
  const me = currentLabel();
  const stops: Promise<() => void>[] = [];
  const keep = (p: Promise<() => void>) => {
    p.catch(() => {});
    stops.push(p);
  };
  try {
    keep(
      listen<{ primary: string; windows: string[] }>(MAIN_WINDOWS_EVENT, (e) => {
        setWindows(e.payload.primary, e.payload.windows);
        void refreshWindows();
      }),
    );
    keep(
      listen<string>(MAIN_FOCUSED_EVENT, (e) => {
        const mine = e.payload === me;
        useMainWindows.setState({ menuOwner: mine });
        // Other windows' titles changed while they were in front.
        if (mine) void refreshWindows();
      }),
    );
    const self = getCurrentWebviewWindow();
    keep(
      self.listen<{ label: string; payload: string }>(TAB_INCOMING_EVENT, (e) => {
        if (e.payload.label === me) void receiveTab(e.payload.payload);
      }),
    );
    keep(
      self.listen<MoveRequest>(TAB_MOVE_REQUEST_EVENT, (e) => {
        const r = e.payload;
        if (r.label === me && r.to !== me) void moveTabToWindow(r.tab, r.to, r.index);
      }),
    );
  } catch {
    // Not inside Tauri: one window, nothing to follow.
  }
  // The sessions this window shows; closing it (not the last) ends them.
  let reported: string | null = null;
  const report = () => {
    const ids = Object.keys(useSessions.getState().sessions).sort();
    const key = ids.join(',');
    if (key === reported) return;
    reported = key;
    call('app_window_sessions', { ids }).catch(() => {
      reported = null; // try again on the next change
    });
  };
  report();
  const stopReport = useSessions.subscribe(report);
  void refreshWindows();
  return () => {
    stopReport();
    for (const s of stops) void s.then((f) => f()).catch(() => {});
  };
}
