import { create } from 'zustand';

import { openAuxWindow } from '../../app/auxWindows';
import { describeError } from '../../ipc/errors';
import { toast } from '../../stores/toasts';

interface ShortcutsState {
  /** The «Сочетания клавиш» window is open. */
  open: boolean;
  /** «Изменить сочетания…» was chosen: Settings → Клавиши opens once the window is gone. */
  editAfterClose: boolean;
  /**
   * The hotkeys section should come into view (`HotkeysSection` takes it).
   * Set in the Settings window when it is asked for the `hotkeys` pane.
   */
  revealHotkeys: boolean;
}

export const useShortcuts = create<ShortcutsState>(() => ({
  open: false,
  editAfterClose: false,
  revealHotkeys: false,
}));

/** Help → Сочетания клавиш (Ctrl+? as in GNOME, the palette, the menus). */
export function openShortcuts() {
  useShortcuts.setState({ open: true, editAfterClose: false });
}

export function closeShortcuts() {
  useShortcuts.setState({ open: false });
}

/**
 * If the window's close animation never ends (no animation events in a hidden
 * window), Settings still opens after this long.
 */
const EDIT_FALLBACK_MS = 600;

/**
 * «Изменить сочетания…»: closes the window, then opens Settings → Клавиши.
 * Settings open only once the window is gone (`shortcutsClosed`): a closing
 * modal puts focus back where it was opened from, and the Settings window
 * should be the one left in front.
 */
export function editShortcuts() {
  useShortcuts.setState({ open: false, editAfterClose: true });
  setTimeout(shortcutsClosed, EDIT_FALLBACK_MS);
}

/** The window's content has unmounted and given focus back: finishes `editShortcuts`. */
export function shortcutsClosed() {
  const s = useShortcuts.getState();
  if (!s.editAfterClose || s.open) return;
  useShortcuts.setState({ editAfterClose: false });
  showHotkeysSettings();
}

/**
 * The Settings window on its Клавиши pane, the first row focused: the window
 * hears the `hotkeys` pane request and sets `revealHotkeys` there
 * (`windows/SettingsWindow.tsx`).
 */
export function showHotkeysSettings() {
  openAuxWindow('settings', 'hotkeys').catch((e) => toast.error(describeError(e)));
}

/** For `HotkeysSection`: true once per `showHotkeysSettings`. */
export function takeHotkeysReveal(): boolean {
  if (!useShortcuts.getState().revealHotkeys) return false;
  useShortcuts.setState({ revealHotkeys: false });
  return true;
}
