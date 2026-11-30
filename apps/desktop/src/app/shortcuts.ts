import type { View } from '../stores/ui';

/**
 * Application keyboard chords. They are chosen so they do not collide with
 * what shells use: Ctrl+Shift+<key> is the de-facto terminal-app convention.
 */
export type AppAction =
  | { type: 'nav'; view: View }
  | { type: 'newTerminal' }
  | { type: 'closeTab' }
  | { type: 'nextTab' }
  | { type: 'prevTab' }
  | { type: 'copy' }
  | { type: 'paste' };

/** Sections in rail order; Ctrl+Shift+<n> opens the n-th. */
export const SECTIONS: View[] = ['terminals', 'connections', 'diagnostics', 'settings'];

type Chord = Pick<KeyboardEvent, 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey' | 'code' | 'key'>;

export function appShortcut(e: Chord): AppAction | null {
  const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;
  if (ctrl && e.code === 'Tab') return { type: e.shiftKey ? 'prevTab' : 'nextTab' };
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
      return { type: 'closeTab' };
    case 'KeyC':
      return { type: 'copy' };
    case 'KeyV':
      return { type: 'paste' };
    default:
      return null;
  }
}

export function shortcutLabel(action: AppAction['type'], n?: number): string {
  switch (action) {
    case 'nav':
      return `Ctrl+Shift+${n}`;
    case 'newTerminal':
      return 'Ctrl+Shift+T';
    case 'closeTab':
      return 'Ctrl+Shift+W';
    case 'nextTab':
      return 'Ctrl+Tab';
    case 'prevTab':
      return 'Ctrl+Shift+Tab';
    case 'copy':
      return 'Ctrl+Shift+C';
    case 'paste':
      return 'Ctrl+Shift+V';
  }
}
