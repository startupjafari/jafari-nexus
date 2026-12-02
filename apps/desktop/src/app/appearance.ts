import type { Theme, UiDensity } from '@jafari-terminal/shared-types';

import { startSystemAccent } from './accent';
import { resolveTheme, THEME_CACHE_KEY } from './theme';

/**
 * Appearance known before the settings arrive. Settings come over IPC after
 * the first render; until then <html> carries the last theme and density this
 * install used (localStorage), or the OS preference on a first start. A light
 * setup therefore does not open dark, and a comfortable one does not jump.
 */

const DENSITY_CACHE_KEY = 'jafari-terminal.uiDensity';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** The theme choice applied last time; `system` when unknown. */
export function cachedTheme(): Theme {
  const v = read(THEME_CACHE_KEY);
  return v === 'dark' || v === 'light' || v === 'system' ? v : 'system';
}

/** The density applied last time; `compact` when unknown. */
export function cachedDensity(): UiDensity {
  return read(DENSITY_CACHE_KEY) === 'comfortable' ? 'comfortable' : 'compact';
}

/** Puts `data-density` on <html> (CSS tokens follow it) and remembers it. */
export function applyDensity(density: UiDensity, root: HTMLElement = document.documentElement) {
  root.dataset.density = density;
  try {
    localStorage.setItem(DENSITY_CACHE_KEY, density);
  } catch {
    // Storage unavailable: the next start opens compact until settings load.
  }
}

/**
 * Before the first render: theme and density from the cache or the OS, and
 * the system accent (app/accent.ts) — the cached one at once, then it follows
 * the setting and the OS for the life of the window. Every window's entry
 * (`main.tsx`) calls this, so every window follows the accent.
 */
export function applyInitialAppearance(root: HTMLElement = document.documentElement) {
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? true;
  const theme = resolveTheme(cachedTheme(), prefersDark);
  root.dataset.theme = theme;
  root.classList.toggle('dark', theme === 'dark');
  root.dataset.density = cachedDensity();
  startSystemAccent(root);
}
