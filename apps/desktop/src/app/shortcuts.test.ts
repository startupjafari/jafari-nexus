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
    expect(key('KeyW')).toEqual({ type: 'closeTab' });
    expect(key('KeyC')).toEqual({ type: 'copy' });
    expect(key('KeyV')).toEqual({ type: 'paste' });
    expect(key('Digit1')).toEqual({ type: 'nav', view: 'terminals' });
    expect(key('Digit4')).toEqual({ type: 'nav', view: 'settings' });
    expect(key('Tab', { shiftKey: false })).toEqual({ type: 'nextTab' });
    expect(key('Tab')).toEqual({ type: 'prevTab' });
  });

  it('leaves shell keys alone', () => {
    // Ctrl+C / Ctrl+W / Alt+digit belong to the shell.
    expect(key('KeyC', { shiftKey: false })).toBeNull();
    expect(key('KeyW', { shiftKey: false })).toBeNull();
    expect(key('Digit1', { ctrlKey: false, shiftKey: false, altKey: true })).toBeNull();
    expect(key('Digit9')).toBeNull();
    expect(key('KeyT', { altKey: true })).toBeNull();
  });
});
