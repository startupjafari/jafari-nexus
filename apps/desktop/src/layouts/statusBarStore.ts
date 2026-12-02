import { create } from 'zustand';

import { OS, type Os } from '../app/platform';
import { CHIP_IDS, normalizeChips, PINNED_CHIPS, type ChipId } from '../features/metrics/chips';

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

/** localStorage key: the KPI chips shown, a JSON list of ids (`features/metrics/chips.ts`). */
export const STATUS_CHIPS_KEY = 'jafari-terminal.statusbar.chips';

/** The stored chip set; every chip when nothing (or nothing readable) is stored. */
function readChips(): ChipId[] {
  try {
    const v = localStorage.getItem(STATUS_CHIPS_KEY);
    if (v !== null) return normalizeChips(JSON.parse(v)) ?? [...CHIP_IDS];
  } catch {
    // Storage unavailable or not JSON: every chip.
  }
  return [...CHIP_IDS];
}

interface StatusBarState {
  visible: boolean;
  toggle: () => void;
  /** KPI chips the user keeps on, in display order (CPU and RAM always). */
  chips: ChipId[];
  /** Turns chip `id` on or off; CPU and RAM stay on. */
  toggleChip: (id: ChipId) => void;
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
  chips: readChips(),
  toggleChip: (id) => {
    if (PINNED_CHIPS.has(id)) return;
    const on = get().chips;
    const chips = normalizeChips(on.includes(id) ? on.filter((c) => c !== id) : [...on, id])!;
    try {
      localStorage.setItem(STATUS_CHIPS_KEY, JSON.stringify(chips));
    } catch {
      // Storage unavailable: the choice lasts for this run only.
    }
    set({ chips });
  },
}));

/** Tests only: re-reads the stored choices (or the defaults for the current OS). */
export function resetStatusBarForTesting() {
  useStatusBar.setState({ visible: readVisible(), chips: readChips() });
}
