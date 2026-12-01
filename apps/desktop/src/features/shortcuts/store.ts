import { create } from 'zustand';

import { useUi } from '../../stores/ui';

interface ShortcutsState {
  /** The «Сочетания клавиш» window is open. */
  open: boolean;
  /** «Изменить сочетания…» was chosen: Settings → Горячие клавиши opens once the window is gone. */
  editAfterClose: boolean;
  /** The hotkeys section of Settings should come into view (`HotkeysSection` takes it). */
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
 * «Изменить сочетания…»: closes the window, then opens Settings → Горячие
 * клавиши. Settings open only once the window is gone (`shortcutsClosed`):
 * a closing modal puts focus back where it was opened from, which would take
 * it away from the hotkeys row.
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

/** Settings with the hotkeys section scrolled into view and its first row focused. */
export function showHotkeysSettings() {
  useShortcuts.setState({ revealHotkeys: true });
  useUi.getState().setView('settings');
}

/** For `HotkeysSection`: true once per `showHotkeysSettings`. */
export function takeHotkeysReveal(): boolean {
  if (!useShortcuts.getState().revealHotkeys) return false;
  useShortcuts.setState({ revealHotkeys: false });
  return true;
}
