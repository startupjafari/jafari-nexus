import type { ITheme } from '@xterm/xterm';

/** Terminal palettes matching the design tokens (navy / electric blue). */
export const TERMINAL_THEMES: Record<'dark' | 'light', ITheme> = {
  dark: {
    background: '#060b17',
    foreground: '#dbe4f0',
    cursor: '#38bdf8',
    cursorAccent: '#060b17',
    selectionBackground: 'rgba(56, 189, 248, 0.30)',
    black: '#0b1426',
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
    background: '#fbfcfe',
    foreground: '#0b1a33',
    cursor: '#0284c7',
    cursorAccent: '#fbfcfe',
    selectionBackground: 'rgba(2, 132, 199, 0.22)',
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

export const DEFAULT_FONT_STACK =
  "'JetBrains Mono', 'Cascadia Mono', 'SF Mono', 'Ubuntu Mono', Menlo, Consolas, 'DejaVu Sans Mono', monospace";
