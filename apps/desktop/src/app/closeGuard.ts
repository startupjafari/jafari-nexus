import { emit } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { create } from 'zustand';

import { reportToCore } from '../boot';
import { api, call } from '../ipc/api';
import { describeError } from '../ipc/errors';
import { useSettings } from '../stores/settings';
import { toast } from '../stores/toasts';

/** Must match `CLOSE_REQUESTED_EVENT` in src-tauri/src/window.rs. */
export const CLOSE_REQUESTED_EVENT = 'jafari-terminal://close-requested';
/** Must match `CLOSE_ACK_EVENT` in src-tauri/src/window.rs. */
export const CLOSE_ACK_EVENT = 'jafari-terminal://close-ack';

interface CloseRequest {
  sessions: number;
  /** The window asked (the shell sends it; older payloads have none). */
  label?: string;
}

interface CloseQuestion {
  open: boolean;
  /** Live sessions the close would end (kept while the dialog animates out). */
  sessions: number;
  /** Closing this window, or quitting the app («Выход»: every window). */
  mode: 'window' | 'quit';
}

export const useCloseQuestion = create<CloseQuestion>(() => ({
  open: false,
  sessions: 0,
  mode: 'window',
}));

/** This window's label; `main` outside Tauri. */
function windowLabel(): string {
  try {
    return getCurrentWebviewWindow().label;
  } catch {
    return 'main';
  }
}

/**
 * Closing the window with live sessions: the shell keeps the window and
 * asks here (it decides, so a hung WebView cannot trap the user). The request
 * is acknowledged at once; then the window closes right away if the user
 * turned the question off, otherwise «Закрыть N активных сессий?» is shown.
 * With several main windows each hears only its own request (and checks the
 * label): N counts the sessions this window shows, or all of them when it is
 * the last window (`main_windows.rs`). Returns the stop function.
 */
export function startCloseGuard(): () => void {
  const me = windowLabel();
  const onRequest = (e: { payload: CloseRequest }) => {
    if (e.payload.label !== undefined && e.payload.label !== me) return;
    emit(CLOSE_ACK_EVENT, { label: me }).catch(() => {});
    if (useSettings.getState().settings?.confirmCloseWithSessions === false) {
      void closeWindow();
      return;
    }
    useCloseQuestion.setState({
      open: true,
      sessions: Math.max(1, e.payload.sessions),
      mode: 'window',
    });
  };
  let stop: Promise<() => void>;
  try {
    stop = getCurrentWebviewWindow().listen<CloseRequest>(CLOSE_REQUESTED_EVENT, onRequest);
  } catch {
    return () => {}; // not inside Tauri
  }
  return () => {
    stop.then((f) => f()).catch(() => {});
  };
}

/** A session still running (as the shell's `is_live`). */
const LIVE = new Set(['idle', 'connecting', 'connected', 'reconnecting']);

/**
 * «Выход» / «Завершить Jafari Terminal» (⌘Q): one question for the live
 * sessions of every window, then the app ends (`app_quit`; the core closes
 * them all on exit). Unlike closing a window, nothing goes to the background.
 */
export async function requestQuit(): Promise<void> {
  let live = 0;
  try {
    live = (await api.sessionsList()).filter((s) => LIVE.has(s.state)).length;
  } catch (e) {
    reportToCore('warn', `quit: cannot count sessions: ${describeError(e)}`);
  }
  if (live > 0 && useSettings.getState().settings?.confirmCloseWithSessions !== false) {
    useCloseQuestion.setState({ open: true, sessions: live, mode: 'quit' });
    return;
  }
  await quit();
}

async function quit() {
  try {
    await call('app_quit', { confirmed: true });
  } catch (e) {
    toast.error(`Не удалось завершить приложение: ${describeError(e)}`);
  }
}

export function cancelClose() {
  useCloseQuestion.setState({ open: false });
}

/** The user said «Закрыть» (or «Завершить»): remember «Больше не спрашивать», then go. */
export async function confirmClose(dontAskAgain: boolean): Promise<void> {
  const { mode } = useCloseQuestion.getState();
  useCloseQuestion.setState({ open: false });
  if (dontAskAgain) {
    try {
      await useSettings.getState().save({ confirmCloseWithSessions: false });
    } catch (e) {
      // Closing matters more than the preference.
      reportToCore('warn', `cannot save confirmCloseWithSessions: ${describeError(e)}`);
    }
  }
  await (mode === 'quit' ? quit() : closeWindow());
}

/** Closes for real: `destroy` skips CloseRequested (it was the question). */
async function closeWindow() {
  try {
    await getCurrentWindow().destroy();
  } catch (e) {
    toast.error(`Не удалось закрыть окно: ${describeError(e)}`);
  }
}

/** «Закрыть 1 активную сессию?», «…2 активные сессии?», «…5 активных сессий?» */
export function closeQuestion(n: number): string {
  const tens = n % 100;
  const ones = n % 10;
  let phrase = 'активных сессий';
  if (ones === 1 && tens !== 11) phrase = 'активную сессию';
  else if (ones >= 2 && ones <= 4 && (tens < 12 || tens > 14)) phrase = 'активные сессии';
  return `Закрыть ${n} ${phrase}?`;
}
