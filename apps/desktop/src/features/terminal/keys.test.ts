import { afterEach, describe, expect, it, vi } from 'vitest';

import { setOsForTesting } from '../../app/platform';
import { terminalKeyFilter } from './registry';

const ev = (type: string, init: KeyboardEventInit) => new KeyboardEvent(type, init);

afterEach(() => setOsForTesting(null));

describe('terminal key filter', () => {
  it('hands app chords to the app and the rest to xterm', () => {
    setOsForTesting('linux');
    const term = { selectAll: vi.fn() };
    const hooks = { onAppKey: (e: KeyboardEvent) => e.ctrlKey && e.shiftKey };
    expect(
      terminalKeyFilter(
        ev('keydown', { code: 'KeyT', ctrlKey: true, shiftKey: true }),
        term,
        hooks,
      ),
    ).toBe(false);
    expect(terminalKeyFilter(ev('keydown', { code: 'KeyC', ctrlKey: true }), term, hooks)).toBe(
      true,
    );
    // Win/Super is left to xterm as before.
    expect(terminalKeyFilter(ev('keydown', { code: 'KeyK', metaKey: true }), term, hooks)).toBe(
      true,
    );
  });

  it('never lets a ⌘ chord reach the shell on macOS', () => {
    setOsForTesting('macos');
    const term = { selectAll: vi.fn() };
    const hooks = { onAppKey: (e: KeyboardEvent) => e.metaKey && e.code === 'KeyT' };
    // App chord: xterm ignores it, the window listener runs the action.
    expect(terminalKeyFilter(ev('keydown', { code: 'KeyT', metaKey: true }), term, hooks)).toBe(
      false,
    );
    // Not an app chord: still not for the shell (⌘⌫ would be DEL, ⌘↩ CR).
    for (const code of ['Backspace', 'Enter', 'KeyK', 'ArrowLeft'])
      expect(terminalKeyFilter(ev('keydown', { code, metaKey: true }), term, hooks), code).toBe(
        false,
      );
    expect(terminalKeyFilter(ev('keypress', { code: 'KeyK', metaKey: true }), term, hooks)).toBe(
      false,
    );
    expect(term.selectAll).not.toHaveBeenCalled();
    // ⌘A selects the buffer.
    const selectAll = ev('keydown', { code: 'KeyA', metaKey: true, cancelable: true });
    expect(terminalKeyFilter(selectAll, term, hooks)).toBe(false);
    expect(term.selectAll).toHaveBeenCalledTimes(1);
    expect(selectAll.defaultPrevented).toBe(true);
    // ⌃ and ⌥ keep going to the shell (⌃C, readline ⌥B with macOptionIsMeta).
    expect(terminalKeyFilter(ev('keydown', { code: 'KeyC', ctrlKey: true }), term, hooks)).toBe(
      true,
    );
    expect(terminalKeyFilter(ev('keydown', { code: 'KeyB', altKey: true }), term, hooks)).toBe(
      true,
    );
  });
});
