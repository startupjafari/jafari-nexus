import { create } from 'zustand';

import { OS, type Os } from '../app/platform';

/** localStorage key: `1` shown, `0` hidden; absent — the platform default. */
export const STATUS_BAR_KEY = 'jafari-terminal.statusBar.visible';

/**
 * Shown by default on Windows and Linux (a status bar is an ordinary part of
 * a productive window there); hidden on macOS, where Apple HIG keeps a bottom
 * bar for rare cases — the user can still turn it on (Вид → Строка состояния).
 */
export function defaultStatusBarVisible(os: Os = OS): boolean {
  return os !== 'macos';
}

function readVisible(): boolean {
  try {
    const v = localStorage.getItem(STATUS_BAR_KEY);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch {
    // Storage unavailable: the platform default.
  }
  return defaultStatusBarVisible();
}

interface StatusBarState {
  visible: boolean;
  toggle: () => void;
}

/** Whether the main window shows its status bar; the choice is kept per install. */
export const useStatusBar = create<StatusBarState>((set, get) => ({
  visible: readVisible(),
  toggle: () => {
    const visible = !get().visible;
    try {
      localStorage.setItem(STATUS_BAR_KEY, visible ? '1' : '0');
    } catch {
      // Storage unavailable: the choice lasts for this run only.
    }
    set({ visible });
  },
}));

/** Tests only: re-reads the stored choice (or the default for the current OS). */
export function resetStatusBarForTesting() {
  useStatusBar.setState({ visible: readVisible() });
}
