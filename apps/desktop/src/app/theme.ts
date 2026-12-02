import type { Theme } from '@jafari-terminal/shared-types';

/**
 * localStorage key of the last applied theme choice. main.tsx reads it before
 * the first render (app/appearance.ts) so a light setup does not open dark.
 */
export const THEME_CACHE_KEY = 'jafari-terminal.theme';

export function resolveTheme(theme: Theme, prefersDark: boolean): 'dark' | 'light' {
  if (theme === 'system') return prefersDark ? 'dark' : 'light';
  return theme;
}

/**
 * Applies the theme to <html> and follows the OS while "system" is selected
 * (the default): `onApplied` runs after every switch, the OS-driven ones
 * included, so things painted outside CSS (xterm) can follow too.
 */
export function applyTheme(
  theme: Theme,
  onApplied: (resolved: 'dark' | 'light') => void = () => {},
): () => void {
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  try {
    localStorage.setItem(THEME_CACHE_KEY, theme);
  } catch {
    // Storage unavailable: the next start resolves from the OS preference.
  }
  const set = () => {
    const resolved = resolveTheme(theme, media?.matches ?? true);
    document.documentElement.dataset.theme = resolved;
    // StudentHub tokens switch on the `.dark` class (Tailwind `dark:` variant too).
    document.documentElement.classList.toggle('dark', resolved === 'dark');
    onApplied(resolved);
  };
  set();
  if (theme !== 'system' || !media) return () => {};
  media.addEventListener('change', set);
  return () => media.removeEventListener('change', set);
}

/** The theme actually shown right now (resolved "system"). */
export function currentTheme(): 'dark' | 'light' {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}
