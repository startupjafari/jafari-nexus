import { emit } from '@tauri-apps/api/event';

import type { Os } from './platform';

/**
 * Background mode for tunnels (ADR-0018, «Трей и фоновый режим»). The shell
 * (`src-tauri/src/tray.rs`) owns the tray icon and decides whether closing
 * the last window hides it; the UI only offers the setting and tells the
 * shell when a close is a real quit.
 */

/** Must match `QUIT_REQUESTED_EVENT` in src-tauri/src/tray.rs. */
export const QUIT_REQUESTED_EVENT = 'jafari-terminal://quit-requested';

export const RUN_IN_BACKGROUND_LABEL = 'Работать в фоне, пока запущены туннели';

/** Where the icon lives and what to expect, in the words of each OS. */
export function runInBackgroundHint(os: Os): string {
  const what = 'Закрытие окна не останавливает туннели';
  switch (os) {
    case 'windows':
      return `${what}: Jafari Terminal остаётся значком в области уведомлений — оттуда можно открыть окно или выйти`;
    case 'macos':
      return `${what}: Jafari Terminal остаётся в строке меню и в Dock — оттуда можно открыть окно или завершить Jafari Terminal`;
    case 'linux':
      return `${what}: Jafari Terminal остаётся значком на панели. В GNOME значок виден только с расширением AppIndicator; без значка окно закрывается как обычно`;
  }
}

/**
 * «Выход» / «Завершить Jafari Terminal»: tells the shell that the close that
 * follows is a quit, so the last window does not go to the background — the
 * app ends and the tunnels stop. The session question still comes first
 * (CloseRequested → close guard). Outside Tauri a close is a quit anyway.
 */
export async function markQuit(): Promise<void> {
  try {
    await emit(QUIT_REQUESTED_EVENT);
  } catch {
    // No shell to tell: closing ends the app as before.
  }
}
