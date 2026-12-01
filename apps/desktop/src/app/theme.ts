import type { Theme } from '@jafari-nexus/shared-types';

export function resolveTheme(theme: Theme, prefersDark: boolean): 'dark' | 'light' {
  if (theme === 'system') return prefersDark ? 'dark' : 'light';
  return theme;
}

/** Applies the theme to <html> and follows the OS while "system" is selected. */
export function applyTheme(theme: Theme): () => void {
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  const set = () => {
    const resolved = resolveTheme(theme, media?.matches ?? true);
    document.documentElement.dataset.theme = resolved;
    // StudentHub tokens switch on the `.dark` class (Tailwind `dark:` variant too).
    document.documentElement.classList.toggle('dark', resolved === 'dark');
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
