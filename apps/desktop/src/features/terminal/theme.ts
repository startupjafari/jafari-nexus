import type { ITheme } from '@xterm/xterm';

/** Terminal palettes matching the StudentHub tokens (`--terminal-bg`, primary blue). */
export const TERMINAL_THEMES: Record<'dark' | 'light', ITheme> = {
  dark: {
    background: '#0f1115',
    foreground: '#e4e8ef',
    cursor: '#5b8def',
    cursorAccent: '#0f1115',
    selectionBackground: 'rgba(91, 141, 239, 0.32)',
    black: '#1b2030',
    red: '#f87171',
    green: '#34d399',
    yellow: '#fbbf24',
    blue: '#60a5fa',
    magenta: '#c084fc',
    cyan: '#22d3ee',
    white: '#cbd5e1',
    brightBlack: '#475569',
    brightRed: '#fca5a5',
    brightGreen: '#6ee7b7',
    brightYellow: '#fde68a',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9',
    brightWhite: '#f8fafc',
  },
  light: {
    background: '#fafbfd',
    foreground: '#1c2230',
    cursor: '#2563eb',
    cursorAccent: '#fafbfd',
    selectionBackground: 'rgba(37, 99, 235, 0.2)',
    black: '#0b1a33',
    red: '#dc2626',
    green: '#059669',
    yellow: '#b45309',
    blue: '#1d4ed8',
    magenta: '#9333ea',
    cyan: '#0e7490',
    white: '#cbd5e1',
    brightBlack: '#64748b',
    brightRed: '#ef4444',
    brightGreen: '#10b981',
    brightYellow: '#d97706',
    brightBlue: '#2563eb',
    brightMagenta: '#a855f7',
    brightCyan: '#0891b2',
    brightWhite: '#ffffff',
  },
};

/** Line height of terminal text (a multiple of the font size). */
export const TERMINAL_LINE_HEIGHT = 1.3;

export const DEFAULT_FONT_STACK =
  "'JetBrains Mono', 'Cascadia Mono', 'SF Mono', 'Ubuntu Mono', Menlo, Consolas, 'DejaVu Sans Mono', monospace";
