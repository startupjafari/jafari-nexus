import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyTheme, currentTheme, resolveTheme } from './theme';

/** A controllable `prefers-color-scheme: dark` query. */
function fakeOsScheme(dark: boolean) {
  const listeners = new Set<() => void>();
  const media = {
    matches: dark,
    media: '(prefers-color-scheme: dark)',
    addEventListener: (_: string, f: () => void) => listeners.add(f),
    removeEventListener: (_: string, f: () => void) => listeners.delete(f),
  };
  vi.spyOn(window, 'matchMedia').mockReturnValue(media as unknown as MediaQueryList);
  return {
    listeners,
    switchTo(next: boolean) {
      media.matches = next;
      listeners.forEach((f) => f());
    },
  };
}

describe('theme', () => {
  afterEach(() => vi.restoreAllMocks());

  it('resolves "system" from the OS preference', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
  });

  it('writes the theme to <html>', () => {
    applyTheme('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    applyTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('follows the OS live while "system" is selected, until undone', () => {
    const os = fakeOsScheme(false);
    const applied = vi.fn();
    const undo = applyTheme('system', applied);
    expect(currentTheme()).toBe('light');
    os.switchTo(true);
    expect(currentTheme()).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    // Terminals hear every switch, the OS-driven one included.
    expect(applied.mock.calls).toEqual([['light'], ['dark']]);
    undo();
    expect(os.listeners.size).toBe(0);
    os.switchTo(false);
    expect(currentTheme()).toBe('dark');
  });

  it('ignores the OS for an explicit choice', () => {
    const os = fakeOsScheme(true);
    applyTheme('light');
    expect(os.listeners.size).toBe(0);
    os.switchTo(false);
    expect(currentTheme()).toBe('light');
  });
});
