import { describe, expect, it } from 'vitest';

import {
  appShortcut,
  chordFor,
  chordOf,
  conflictFor,
  setCustomBindings,
  validateChord,
} from './shortcuts';

const key = (code: string, mods: Partial<KeyboardEvent> = {}) =>
  appShortcut({
    ctrlKey: true,
    shiftKey: true,
    altKey: false,
    metaKey: false,
    key: '',
    code,
    ...mods,
  });

describe('appShortcut', () => {
  it('maps terminal-app chords', () => {
    expect(key('KeyT')).toEqual({ type: 'newTerminal' });
    expect(key('KeyW')).toEqual({ type: 'closePane' });
    expect(key('KeyD')).toEqual({ type: 'split', direction: 'row' });
    expect(key('KeyE')).toEqual({ type: 'split', direction: 'column' });
    expect(key('PageDown')).toEqual({ type: 'moveTab', delta: 1 });
    expect(key('Digit3', { ctrlKey: false, shiftKey: false, altKey: true })).toEqual({
      type: 'gotoTab',
      index: 2,
    });
    expect(key('ArrowLeft', { ctrlKey: false, shiftKey: false, altKey: true })).toEqual({
      type: 'focusPane',
      dir: 'left',
    });
    expect(key('ArrowRight', { ctrlKey: false, altKey: true })).toEqual({
      type: 'resizePane',
      delta: 0.05,
    });
    expect(key('KeyC')).toEqual({ type: 'copy' });
    expect(key('KeyV')).toEqual({ type: 'paste' });
    expect(key('Digit1')).toEqual({ type: 'nav', view: 'terminals' });
    expect(key('Digit3')).toEqual({ type: 'nav', view: 'files' });
    expect(key('Digit4')).toEqual({ type: 'nav', view: 'snippets' });
    expect(key('Digit6')).toEqual({ type: 'nav', view: 'settings' });
    expect(key('KeyP')).toEqual({ type: 'palette' });
    expect(key('KeyF')).toEqual({ type: 'search' });
    expect(key('KeyB')).toEqual({ type: 'broadcast' });
    expect(key('Tab', { shiftKey: false })).toEqual({ type: 'nextTab' });
    expect(key('Tab')).toEqual({ type: 'prevTab' });
  });

  it('applies custom bindings and reports conflicts', () => {
    setCustomBindings({ newTerminal: 'Ctrl+Alt+N', palette: 'none' });
    expect(key('KeyT')).toBeNull();
    expect(key('KeyN', { shiftKey: false, altKey: true })).toEqual({ type: 'newTerminal' });
    expect(key('KeyP')).toBeNull();
    expect(chordFor('palette')).toBeNull();
    expect(conflictFor('palette', 'Ctrl+Shift+W')?.id).toBe('closePane');
    expect(conflictFor('closePane', 'Ctrl+Shift+W')).toBeNull();
    setCustomBindings({});
    expect(key('KeyT')).toEqual({ type: 'newTerminal' });
  });

  it('normalises chords and keeps custom ones out of the shell', () => {
    expect(
      chordOf({
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        metaKey: false,
        key: 'T',
        code: 'KeyT',
      }),
    ).toBe('Ctrl+Shift+T');
    expect(
      chordOf({
        ctrlKey: true,
        shiftKey: false,
        altKey: false,
        metaKey: false,
        key: 'Control',
        code: 'ControlLeft',
      }),
    ).toBeNull();
    expect(validateChord('Ctrl+Shift+K')).toBeNull();
    expect(validateChord('Ctrl+Alt+K')).toBeNull();
    expect(validateChord('Alt+F5')).toBeNull();
    expect(validateChord('Ctrl+K')).not.toBeNull(); // kill-line
    expect(validateChord('Alt+B')).not.toBeNull(); // readline
    expect(validateChord('F5')).not.toBeNull();
    expect(validateChord('Ctrl+Shift+Enter')).not.toBeNull();
  });

  it('leaves shell keys alone', () => {
    // Ctrl+C / Ctrl+W / Alt+letters belong to the shell.
    expect(key('KeyC', { shiftKey: false })).toBeNull();
    expect(key('KeyW', { shiftKey: false })).toBeNull();
    expect(key('KeyB', { ctrlKey: false, shiftKey: false, altKey: true })).toBeNull(); // Alt+B: readline
    expect(key('Digit9')).toBeNull();
    expect(key('KeyT', { altKey: true })).toBeNull();
  });
});
