import { describe, expect, it } from 'vitest';

import { appShortcut } from './shortcuts';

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
    expect(key('Digit5')).toEqual({ type: 'nav', view: 'settings' });
    expect(key('Tab', { shiftKey: false })).toEqual({ type: 'nextTab' });
    expect(key('Tab')).toEqual({ type: 'prevTab' });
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
