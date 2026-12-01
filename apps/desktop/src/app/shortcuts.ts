import type { Direction } from '../features/workspace/layout';
import type { View } from '../stores/ui';

/**
 * Application keyboard chords, chosen not to collide with what shells use:
 * Ctrl+Shift+<key> (terminal-app convention) and Alt+<digit/arrow> for tabs
 * and panes.
 */
export type AppAction =
  | { type: 'nav'; view: View }
  | { type: 'newTerminal' }
  | { type: 'closePane' }
  | { type: 'nextTab' }
  | { type: 'prevTab' }
  | { type: 'gotoTab'; index: number }
  | { type: 'moveTab'; delta: 1 | -1 }
  | { type: 'renameTab' }
  | { type: 'split'; direction: 'row' | 'column' }
  | { type: 'focusPane'; dir: Direction }
  | { type: 'resizePane'; delta: number }
  | { type: 'saveWorkspace' }
  | { type: 'copy' }
  | { type: 'paste' };

/** Sections in rail order; Ctrl+Shift+<n> opens the n-th. */
export const SECTIONS: View[] = ['terminals', 'connections', 'files', 'diagnostics', 'settings'];

type Chord = Pick<KeyboardEvent, 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey' | 'code' | 'key'>;

const ARROWS: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

export function appShortcut(e: Chord): AppAction | null {
  if (e.metaKey) return null;
  const ctrl = e.ctrlKey && !e.altKey;
  if (ctrl && e.code === 'Tab') return { type: e.shiftKey ? 'prevTab' : 'nextTab' };
  if (e.altKey && !e.ctrlKey) {
    const digit = /^Digit([1-9])$/.exec(e.code);
    if (digit && !e.shiftKey) return { type: 'gotoTab', index: Number(digit[1]) - 1 };
    const dir = ARROWS[e.code];
    if (dir && !e.shiftKey) return { type: 'focusPane', dir };
    if (dir && e.shiftKey) {
      return { type: 'resizePane', delta: dir === 'right' || dir === 'down' ? 0.05 : -0.05 };
    }
    return null;
  }
  if (!ctrl || !e.shiftKey) return null;
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (digit) {
    const view = SECTIONS[Number(digit[1]) - 1];
    return view ? { type: 'nav', view } : null;
  }
  switch (e.code) {
    case 'KeyT':
      return { type: 'newTerminal' };
    case 'KeyW':
      return { type: 'closePane' };
    case 'KeyC':
      return { type: 'copy' };
    case 'KeyV':
      return { type: 'paste' };
    case 'KeyD':
      return { type: 'split', direction: 'row' };
    case 'KeyE':
      return { type: 'split', direction: 'column' };
    case 'KeyR':
      return { type: 'renameTab' };
    case 'KeyS':
      return { type: 'saveWorkspace' };
    case 'PageUp':
      return { type: 'moveTab', delta: -1 };
    case 'PageDown':
      return { type: 'moveTab', delta: 1 };
    default:
      return null;
  }
}

/** Shortcut text for menus and tooltips. */
export const SHORTCUT_LABELS = {
  newTerminal: 'Ctrl+Shift+T',
  closePane: 'Ctrl+Shift+W',
  splitRight: 'Ctrl+Shift+D',
  splitDown: 'Ctrl+Shift+E',
  renameTab: 'Ctrl+Shift+R',
  saveWorkspace: 'Ctrl+Shift+S',
  moveTabLeft: 'Ctrl+Shift+PgUp',
  moveTabRight: 'Ctrl+Shift+PgDn',
  focusPane: 'Alt+стрелки',
  resizePane: 'Alt+Shift+стрелки',
  gotoTab: 'Alt+1…9',
} as const;
