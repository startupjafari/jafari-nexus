import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { create } from 'zustand';

import { reportToCore } from '../boot';
import { describeError } from '../ipc/errors';
import { useSettings } from '../stores/settings';
import { toast } from '../stores/toasts';

/** Must match `CLOSE_REQUESTED_EVENT` in src-tauri/src/window.rs. */
export const CLOSE_REQUESTED_EVENT = 'nexus://close-requested';
/** Must match `CLOSE_ACK_EVENT` in src-tauri/src/window.rs. */
export const CLOSE_ACK_EVENT = 'nexus://close-ack';

interface CloseRequest {
  sessions: number;
}

interface CloseQuestion {
  open: boolean;
  /** Live sessions the close would end (kept while the dialog animates out). */
  sessions: number;
}

export const useCloseQuestion = create<CloseQuestion>(() => ({ open: false, sessions: 0 }));

/**
 * Closing the window with live sessions: the shell keeps the window and
 * asks here (it decides, so a hung WebView cannot trap the user). The request
 * is acknowledged at once; then the window closes right away if the user
 * turned the question off, otherwise «Закрыть N активных сессий?» is shown.
 * Returns the stop function.
 */
export function startCloseGuard(): () => void {
  const stop = listen<CloseRequest>(CLOSE_REQUESTED_EVENT, (e) => {
    emit(CLOSE_ACK_EVENT).catch(() => {});
    if (useSettings.getState().settings?.confirmCloseWithSessions === false) {
      void closeWindow();
      return;
    }
    useCloseQuestion.setState({ open: true, sessions: Math.max(1, e.payload.sessions) });
  });
  return () => {
    stop.then((f) => f()).catch(() => {});
  };
}

export function cancelClose() {
  useCloseQuestion.setState({ open: false });
}

/** The user said «Закрыть»: remember «Больше не спрашивать», then close. */
export async function confirmClose(dontAskAgain: boolean): Promise<void> {
  useCloseQuestion.setState({ open: false });
  if (dontAskAgain) {
    try {
      await useSettings.getState().save({ confirmCloseWithSessions: false });
    } catch (e) {
      // Closing matters more than the preference.
      reportToCore('warn', `cannot save confirmCloseWithSessions: ${describeError(e)}`);
    }
  }
  await closeWindow();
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
