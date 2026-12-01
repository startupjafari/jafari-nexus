import { afterEach, describe, expect, it } from 'vitest';

import { setOsForTesting } from './platform';
import {
  ACTIONS,
  appShortcut,
  appShortcutDef,
  chordFor,
  chordLabel,
  chordOf,
  chordsOf,
  conflictFor,
  SHORTCUT_LABELS,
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

/** ⌘-based chord (macOS). */
const cmd = (code: string, mods: Partial<KeyboardEvent> = {}) =>
  key(code, { ctrlKey: false, shiftKey: false, metaKey: true, ...mods });

afterEach(() => {
  setOsForTesting(null);
  setCustomBindings({});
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
    // Sections in sidebar order: Терминалы, Серверы, Туннели, История.
    expect(key('Digit1')).toEqual({ type: 'nav', view: 'terminals' });
    expect(key('Digit2')).toEqual({ type: 'nav', view: 'servers' });
    expect(key('Digit3')).toEqual({ type: 'nav', view: 'tunnels' });
    expect(key('Digit4')).toEqual({ type: 'nav', view: 'history' });
    expect(key('Digit5')).toBeNull();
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

  it('adds settings and font zoom on Windows/Linux', () => {
    setOsForTesting('linux');
    const ctrl = (code: string, shiftKey = false) => key(code, { shiftKey });
    expect(ctrl('Comma')).toEqual({ type: 'settings' });
    expect(ctrl('Equal')).toEqual({ type: 'fontZoom', delta: 1 });
    expect(ctrl('Equal', true)).toEqual({ type: 'fontZoom', delta: 1 }); // Ctrl++
    expect(ctrl('Minus')).toEqual({ type: 'fontZoom', delta: -1 });
    expect(ctrl('Digit0')).toEqual({ type: 'fontZoom', delta: 0 });
    expect(chordLabel('palette')).toBe('Ctrl+Shift+P');
    expect(SHORTCUT_LABELS.focusPane).toBe('Alt+стрелки');
    expect(SHORTCUT_LABELS.resizePane).toBe('Alt+Shift+стрелки');
    expect(SHORTCUT_LABELS.gotoTab).toBe('Alt+1…9');
  });

  it('has per-OS window commands: GNOME quits with Ctrl+Shift+Q, Windows with Alt+F4', () => {
    setOsForTesting('linux');
    expect(key('KeyQ')).toEqual({ type: 'quit' });
    expect(key('KeyO')).toEqual({ type: 'connect' });
    expect(key('Slash')).toEqual({ type: 'showShortcuts' }); // Ctrl+?
    expect(key('F11', { ctrlKey: false, shiftKey: false })).toEqual({ type: 'toggleFullscreen' });
    // Windows: Alt+F4 is the system's; Ctrl+Shift+Q stays with the shell.
    setOsForTesting('windows');
    expect(chordFor('quit')).toBeNull();
    expect(key('KeyQ')).toBeNull();
    expect(key('F11', { ctrlKey: false, shiftKey: false })).toEqual({ type: 'toggleFullscreen' });
    // Per-OS defaults without switching the OS (menu models are built per OS).
    const quit = ACTIONS.find((a) => a.id === 'quit')!;
    expect(chordsOf(quit, {}, 'linux')).toEqual(['Ctrl+Shift+Q']);
    expect(chordsOf(quit, {}, 'macos')).toEqual(['Meta+Q']);
    expect(chordsOf(quit, {}, 'windows')).toEqual([]);
    // A binding the OS cannot use (Super on Linux) falls back to its default.
    expect(chordsOf(quit, { quit: 'Ctrl+Alt+Q' }, 'linux')).toEqual(['Ctrl+Alt+Q']);
    expect(chordsOf(quit, { quit: 'Meta+K' }, 'linux')).toEqual(['Ctrl+Shift+Q']);
  });

  it('finds the action behind a key press', () => {
    setOsForTesting('linux');
    const ev = {
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      metaKey: false,
      key: '',
      code: 'KeyT',
    };
    expect(appShortcutDef(ev)?.id).toBe('newTerminal');
    expect(appShortcutDef({ ...ev, code: 'KeyK' })).toBeNull();
  });

  it('defaults to ⌘ chords on macOS', () => {
    setOsForTesting('macos');
    expect(cmd('KeyT')).toEqual({ type: 'newTerminal' });
    expect(cmd('KeyW')).toEqual({ type: 'closePane' });
    expect(cmd('KeyD')).toEqual({ type: 'split', direction: 'row' });
    expect(cmd('KeyD', { shiftKey: true })).toEqual({ type: 'split', direction: 'column' });
    expect(cmd('KeyF')).toEqual({ type: 'search' });
    expect(cmd('Digit1')).toEqual({ type: 'gotoTab', index: 0 });
    expect(cmd('Digit9')).toEqual({ type: 'gotoTab', index: 8 });
    expect(cmd('BracketRight', { shiftKey: true })).toEqual({ type: 'nextTab' });
    expect(cmd('BracketLeft', { shiftKey: true })).toEqual({ type: 'prevTab' });
    // Ctrl+Tab stays as a second chord.
    expect(key('Tab', { shiftKey: false })).toEqual({ type: 'nextTab' });
    expect(key('Tab')).toEqual({ type: 'prevTab' });
    expect(cmd('KeyP', { shiftKey: true })).toEqual({ type: 'palette' });
    expect(cmd('KeyC')).toEqual({ type: 'copy' });
    expect(cmd('KeyV')).toEqual({ type: 'paste' });
    expect(cmd('KeyL', { shiftKey: true })).toEqual({ type: 'snippetPicker' });
    expect(cmd('KeyB', { shiftKey: true })).toEqual({ type: 'broadcast' });
    expect(cmd('KeyR', { shiftKey: true })).toEqual({ type: 'renameTab' });
    expect(cmd('KeyS', { shiftKey: true })).toEqual({ type: 'saveWorkspace' });
    expect(cmd('Digit2', { altKey: true })).toEqual({ type: 'nav', view: 'servers' });
    expect(cmd('Digit4', { altKey: true })).toEqual({ type: 'nav', view: 'history' });
    // ⌃⌘S: Show/Hide Sidebar; ⌥⌘I: the inspector (as in Apple's apps).
    expect(cmd('KeyS', { ctrlKey: true })).toEqual({ type: 'toggleSidebar' });
    expect(cmd('KeyI', { altKey: true })).toEqual({ type: 'toggleInspector' });
    expect(cmd('Comma')).toEqual({ type: 'settings' });
    expect(cmd('Equal')).toEqual({ type: 'fontZoom', delta: 1 });
    expect(cmd('Minus')).toEqual({ type: 'fontZoom', delta: -1 });
    expect(cmd('Digit0')).toEqual({ type: 'fontZoom', delta: 0 });
    expect(cmd('ArrowLeft', { altKey: true })).toEqual({ type: 'focusPane', dir: 'left' });
    // The Windows/Linux chords are not app chords there: the shell gets them.
    expect(key('KeyT')).toBeNull();
    expect(key('Digit1', { ctrlKey: false, shiftKey: false, altKey: true })).toBeNull();
    // ⌘H / ⌘M are the app and Window menus' own items: left alone.
    for (const code of ['KeyH', 'KeyM']) expect(cmd(code), code).toBeNull();
    // ⌘Q is the app's «Завершить» (asks first with live sessions), not macOS's Quit.
    expect(cmd('KeyQ')).toEqual({ type: 'quit' });
    expect(cmd('KeyW', { shiftKey: true })).toEqual({ type: 'closeWindow' });
    expect(cmd('KeyO')).toEqual({ type: 'connect' });
    // ⌃⌘F is the View menu's own Full Screen item.
    expect(cmd('KeyF', { ctrlKey: true })).toBeNull();
    expect(chordLabel('palette')).toBe('⇧⌘P');
    expect(chordLabel('nextTab')).toBe('⇧⌘]');
    expect(SHORTCUT_LABELS.newTerminal).toBe('⌘T');
    expect(SHORTCUT_LABELS.focusPane).toBe('⌥⌘ стрелки');
    expect(SHORTCUT_LABELS.gotoTab).toBe('⌘1…9');
  });

  it('opens a new window with ⌘N, Ctrl+Shift+N elsewhere (Ctrl+N stays with the shell)', () => {
    setOsForTesting('macos');
    expect(cmd('KeyN')).toEqual({ type: 'newWindow' });
    expect(chordLabel('newWindow')).toBe('⌘N');
    for (const os of ['windows', 'linux'] as const) {
      setOsForTesting(os);
      expect(key('KeyN'), os).toEqual({ type: 'newWindow' });
      expect(key('KeyN', { shiftKey: false }), os).toBeNull();
      expect(chordLabel('newWindow'), os).toBe('Ctrl+Shift+N');
    }
  });

  it('every OS has a conflict-free default table', () => {
    for (const os of ['macos', 'windows', 'linux'] as const) {
      setOsForTesting(os);
      const seen = new Map<string, string>();
      for (const a of ACTIONS)
        for (const c of chordsOf(a, {})) {
          expect(seen.get(c), `${os}: ${c}`).toBeUndefined();
          seen.set(c, a.id);
        }
    }
  });

  it('leaves the sidebar and inspector unbound on Windows/Linux (Ctrl+Shift+B is Broadcast)', () => {
    for (const os of ['windows', 'linux'] as const) {
      setOsForTesting(os);
      expect(chordFor('toggleSidebar'), os).toBeNull();
      expect(chordFor('toggleInspector'), os).toBeNull();
      expect(key('KeyB')).toEqual({ type: 'broadcast' });
      // A chord of the user's own works.
      setCustomBindings({ toggleSidebar: 'Ctrl+Alt+B' });
      expect(key('KeyB', { shiftKey: false, altKey: true })).toEqual({ type: 'toggleSidebar' });
      setCustomBindings({});
    }
    setOsForTesting('macos');
    expect(chordLabel('toggleSidebar')).toBe('⌃⌘S');
    expect(chordLabel('toggleInspector')).toBe('⌥⌘I');
  });

  it('falls back to the OS default for a binding saved on another OS', () => {
    setOsForTesting('linux');
    setCustomBindings({ newTerminal: 'Meta+N', closePane: 'Ctrl+Alt+W' });
    expect(chordFor('newTerminal')).toBe('Ctrl+Shift+T');
    expect(key('KeyT')).toEqual({ type: 'newTerminal' });
    expect(key('KeyN', { ctrlKey: false, shiftKey: false, metaKey: true })).toBeNull();
    expect(chordFor('closePane')).toBe('Ctrl+Alt+W');
    setOsForTesting('macos');
    expect(chordFor('newTerminal')).toBe('Meta+N');
    expect(cmd('KeyN')).toEqual({ type: 'newTerminal' });
    expect(cmd('KeyT')).toBeNull();
    // A Linux chord is still a valid choice on a Mac.
    expect(key('KeyW', { shiftKey: false, altKey: true })).toEqual({ type: 'closePane' });
  });

  it('rebinding drops the extra default chords', () => {
    setOsForTesting('macos');
    setCustomBindings({ nextTab: 'Alt+Meta+Right' });
    expect(key('Tab', { shiftKey: false })).toBeNull();
    expect(conflictFor('palette', 'Ctrl+Shift+Tab')?.id).toBe('prevTab');
    expect(conflictFor('palette', 'Ctrl+Tab', {})?.id).toBe('nextTab');
  });

  it('validates custom chords per OS', () => {
    setOsForTesting('macos');
    expect(validateChord('Meta+K')).toBeNull();
    expect(validateChord('Shift+Meta+K')).toBeNull();
    expect(validateChord('Ctrl+Shift+K')).toBeNull();
    expect(validateChord('Meta+Q')).toMatch(/macOS/);
    expect(validateChord('Meta+H')).toMatch(/macOS/);
    expect(validateChord('Meta+Space')).toMatch(/macOS/);
    expect(validateChord('Ctrl+K')).toMatch(/⌘/);
    expect(validateChord('Alt+B')).toMatch(/readline/);
    expect(validateChord('Meta+Enter')).not.toBeNull();
    expect(validateChord('Meta+K', 'linux')).toMatch(/Super/);
    expect(validateChord('Meta+K', 'windows')).toMatch(/Win/);
    expect(validateChord('Hyper+K', 'linux')).not.toBeNull();
  });

  it('leaves editing keys to text fields', () => {
    setOsForTesting('macos');
    const input = document.createElement('input');
    const at = (target: Element, code: string, mods: Partial<KeyboardEvent> = {}) =>
      appShortcut({
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        metaKey: true,
        key: '',
        code,
        target,
        ...mods,
      });
    expect(at(input, 'KeyV')).toBeNull();
    expect(at(input, 'KeyC')).toBeNull();
    expect(at(input, 'ArrowLeft', { shiftKey: true })).toBeNull(); // select to line start
    expect(at(input, 'KeyT')).toEqual({ type: 'newTerminal' });
    // The terminal's own textarea is not a text field.
    const xterm = document.createElement('div');
    xterm.className = 'xterm';
    const helper = document.createElement('textarea');
    xterm.appendChild(helper);
    expect(at(helper, 'KeyV')).toEqual({ type: 'paste' });
    expect(at(helper, 'ArrowLeft', { shiftKey: true })).toEqual({ type: 'moveTab', delta: -1 });
    expect(at(document.createElement('div'), 'KeyC')).toEqual({ type: 'copy' });
    // Same on Linux for the terminal's copy/paste.
    setOsForTesting('linux');
    const pc = { metaKey: false, ctrlKey: true, shiftKey: true };
    expect(at(input, 'KeyV', pc)).toBeNull();
    expect(at(input, 'KeyT', pc)).toEqual({ type: 'newTerminal' });
    expect(at(helper, 'KeyV', pc)).toEqual({ type: 'paste' });
  });

  it('toggles the snippets pane; the quick picker keeps its chord', () => {
    const pane = { type: 'toggleSnippetsPane' };
    for (const os of ['linux', 'windows'] as const) {
      setOsForTesting(os);
      expect(key('KeyY'), os).toEqual(pane);
      expect(key('KeyL'), os).toEqual({ type: 'snippetPicker' });
      expect(chordLabel('toggleSnippetsPane'), os).toBe('Ctrl+Shift+Y');
    }
    setOsForTesting('macos');
    expect(cmd('KeyL', { ctrlKey: true })).toEqual(pane);
    expect(cmd('KeyL', { shiftKey: true })).toEqual({ type: 'snippetPicker' });
    expect(chordLabel('toggleSnippetsPane')).toBe('⌃⌘L');
    expect(validateChord('Ctrl+Meta+L')).toBeNull();
  });
});
