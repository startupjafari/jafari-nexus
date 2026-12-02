import { create } from 'zustand';

import { activeSessionId } from '../../stores/layout';
import { useUi } from '../../stores/ui';
import { getTerm } from '../terminal/registry';

/**
 * The snippets pane next to the terminal (GNOME HIG «Utility panes»: on the
 * right, subordinate to the main view, shown and hidden by the user). Open
 * state, width and the favourites filter are kept between runs; folded
 * categories last for the session.
 */
export const PANE_WIDTH_MIN = 240;
export const PANE_WIDTH_MAX = 420;
export const PANE_WIDTH_DEFAULT = 300;
/** Narrower windows get the pane over the terminal instead of beside it. */
export const PANE_OVERLAY_BELOW = 1008;

const STORAGE_KEY = 'jafari-terminal.snippetsPane';

interface Saved {
  open: boolean;
  width: number;
  onlyFavorites: boolean;
}

const DEFAULTS: Saved = { open: false, width: PANE_WIDTH_DEFAULT, onlyFavorites: false };

export function clampPaneWidth(px: number): number {
  if (!Number.isFinite(px)) return PANE_WIDTH_DEFAULT;
  return Math.min(PANE_WIDTH_MAX, Math.max(PANE_WIDTH_MIN, Math.round(px)));
}

/** What the last run kept; defaults for anything missing or unreadable. */
export function readSavedPane(): Saved {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const v = JSON.parse(raw) as Partial<Saved>;
    return {
      open: v.open === true,
      width: typeof v.width === 'number' ? clampPaneWidth(v.width) : PANE_WIDTH_DEFAULT,
      onlyFavorites: v.onlyFavorites === true,
    };
  } catch {
    return DEFAULTS;
  }
}

function save(s: Saved) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ open: s.open, width: s.width, onlyFavorites: s.onlyFavorites }),
    );
  } catch {
    // Storage unavailable: the choice lasts for this session only.
  }
}

interface PaneState extends Saved {
  /** Folded categories ('' = without a category). */
  collapsed: string[];
  /** «Новый сниппет» was asked for (menu, palette): the pane opens its form. */
  pendingNew: boolean;
  /** The pane was opened from the keyboard: its search field takes focus. */
  pendingFocus: boolean;
  setOpen: (open: boolean) => void;
  setWidth: (px: number) => void;
  setOnlyFavorites: (on: boolean) => void;
  toggleCategory: (category: string) => void;
}

export const useSnippetsPane = create<PaneState>((set, get) => {
  const persist = (patch: Partial<Saved>) => {
    set(patch);
    save(get());
  };
  return {
    ...readSavedPane(),
    collapsed: [],
    pendingNew: false,
    pendingFocus: false,
    setOpen: (open) => persist({ open }),
    setWidth: (px) => {
      const width = clampPaneWidth(px);
      if (width !== get().width) persist({ width });
    },
    setOnlyFavorites: (onlyFavorites) => persist({ onlyFavorites }),
    toggleCategory: (category) =>
      set((s) => ({
        collapsed: s.collapsed.includes(category)
          ? s.collapsed.filter((c) => c !== category)
          : [...s.collapsed, category],
      })),
  };
});

/** Marks the pane's root element (focus checks). */
export const PANE_ATTR = 'data-snippets-pane';

function focusInPane(): boolean {
  const el = document.activeElement;
  return el instanceof Element && el.closest(`[${PANE_ATTR}]`) !== null;
}

/** Keyboard focus back to the active terminal, if there is one. */
export function focusActiveTerminal() {
  const sid = activeSessionId();
  if (sid) getTerm(sid)?.term.focus();
}

/** Shows the pane (in the terminals view, where it lives) and focuses its search. */
export function showSnippetsPane() {
  useUi.getState().setView('terminals');
  useSnippetsPane.setState({ pendingFocus: true });
  useSnippetsPane.getState().setOpen(true);
}

/** Hides the pane; focus inside it goes back to the terminal instead of nowhere. */
export function hideSnippetsPane() {
  const hadFocus = focusInPane();
  useSnippetsPane.setState({ pendingNew: false });
  useSnippetsPane.getState().setOpen(false);
  if (hadFocus) focusActiveTerminal();
}

/**
 * «Панель сниппетов» (View menu, palette, chord). Outside the terminals view
 * the pane cannot be seen, so the command shows it there instead of hiding it.
 */
export function toggleSnippetsPane() {
  const visible = useUi.getState().view === 'terminals' && useSnippetsPane.getState().open;
  if (visible) hideSnippetsPane();
  else showSnippetsPane();
}

/** «Создать → Сниппет…»: the pane opens with the new-snippet form. */
export function requestNewSnippet() {
  useUi.getState().setView('terminals');
  useSnippetsPane.setState({ pendingNew: true });
  useSnippetsPane.getState().setOpen(true);
}
