import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyDensity, applyInitialAppearance, cachedDensity, cachedTheme } from './appearance';
import { applyTheme } from './theme';

function osPrefersDark(dark: boolean) {
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: dark,
    media: '(prefers-color-scheme: dark)',
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as MediaQueryList);
}

describe('appearance before the settings arrive', () => {
  let root: HTMLElement;
  beforeEach(() => {
    localStorage.clear();
    root = document.createElement('html');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('follows the OS on a first start: a light system opens light', () => {
    osPrefersDark(false);
    applyInitialAppearance(root);
    expect(root.dataset.theme).toBe('light');
    expect(root.classList.contains('dark')).toBe(false);
    expect(root.dataset.density).toBe('compact');
  });

  it('opens with the theme applied last time', () => {
    osPrefersDark(false);
    applyTheme('dark');
    expect(cachedTheme()).toBe('dark');
    applyInitialAppearance(root);
    expect(root.dataset.theme).toBe('dark');
    expect(root.classList.contains('dark')).toBe(true);

    // "system" is cached as the choice and resolved from the OS again.
    applyTheme('system');
    applyInitialAppearance(root);
    expect(root.dataset.theme).toBe('light');
  });

  it('remembers the density', () => {
    applyDensity('comfortable', root);
    expect(root.dataset.density).toBe('comfortable');
    expect(cachedDensity()).toBe('comfortable');
    const next = document.createElement('html');
    applyInitialAppearance(next);
    expect(next.dataset.density).toBe('comfortable');
  });

  it('falls back to the defaults when storage is unavailable', () => {
    osPrefersDark(true);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(() => applyDensity('comfortable', root)).not.toThrow();
    expect(() => applyTheme('light')).not.toThrow();
    expect(cachedTheme()).toBe('system');
    expect(cachedDensity()).toBe('compact');
    applyInitialAppearance(root);
    expect(root.dataset.theme).toBe('dark');
    expect(root.dataset.density).toBe('compact');
  });
});
