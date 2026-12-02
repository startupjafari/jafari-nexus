/**
 * The OS the WebView runs on, known synchronously at startup: WKWebView says
 * "Macintosh", WebView2 says "Windows", WebKitGTK says "X11; Linux". Shortcut
 * defaults, how chords are written and dialog button order follow it.
 */
export type Os = 'macos' | 'windows' | 'linux';

/** OS from a user-agent string; anything unknown is treated as Linux. */
export function detectOs(userAgent: string): Os {
  if (/Macintosh|Mac OS X|iPhone|iPad/.test(userAgent)) return 'macos';
  if (/Windows/.test(userAgent)) return 'windows';
  return 'linux';
}

const detected: Os = detectOs(typeof navigator === 'undefined' ? '' : navigator.userAgent);

/** The current OS (live binding: follows `setOsForTesting`). */
export let OS: Os = detected;
/** macOS: ⌘ is the main modifier, chords are written as symbols. */
export let isMac = OS === 'macos';
/**
 * Primary button first in a dialog's button row: Windows (ContentDialog puts
 * the primary action leftmost). macOS and GNOME put Cancel first and the
 * action last.
 */
export let dialogActionFirst = OS === 'windows';

/** Tests only: pretend to run on `os` (`null` = back to the detected OS). */
export function setOsForTesting(os: Os | null) {
  OS = os ?? detected;
  isMac = OS === 'macos';
  dialogActionFirst = OS === 'windows';
}

/** Puts `data-os` on <html> so CSS can follow the platform. Call before render. */
export function applyPlatformAttributes(root: HTMLElement = document.documentElement) {
  root.dataset.os = OS;
}

const MAC_MODS: Record<string, string> = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' };
const MOD_ORDER = ['Ctrl', 'Alt', 'Shift', 'Meta'];

const KEY_TEXT: Record<string, string> = {
  Left: '←',
  Right: '→',
  Up: '↑',
  Down: '↓',
  Slash: '/',
  Backslash: '\\',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
};

const MAC_KEYS: Record<string, string> = {
  Tab: '⇥',
  Enter: '↩',
  Backspace: '⌫',
  Delete: '⌦',
  Escape: '⎋',
  PageUp: '⇞',
  PageDown: '⇟',
  Home: '↖',
  End: '↘',
  Space: 'Space',
};

const PC_KEYS: Record<string, string> = { Escape: 'Esc', Delete: 'Del', Insert: 'Ins' };

/**
 * Chord text for people. Takes the stored form (`Ctrl+Shift+P`,
 * `Shift+Meta+P`); macOS gets symbols in HIG order ⌃⌥⇧⌘ without separators
 * (`⇧⌘P`), Windows and Linux get `Ctrl+Shift+P` (Meta is Win / Super).
 */
export function formatChord(chord: string, os: Os = OS): string {
  const parts = chord.split('+');
  const key = parts.pop() ?? '';
  const mods = MOD_ORDER.filter((m) => parts.includes(m));
  if (os === 'macos') {
    return mods.map((m) => MAC_MODS[m]).join('') + (MAC_KEYS[key] ?? KEY_TEXT[key] ?? key);
  }
  const meta = os === 'windows' ? 'Win' : 'Super';
  return [...mods.map((m) => (m === 'Meta' ? meta : m)), PC_KEYS[key] ?? KEY_TEXT[key] ?? key].join(
    '+',
  );
}

const ARIA_MODS: Record<string, string> = {
  Ctrl: 'Control',
  Alt: 'Alt',
  Shift: 'Shift',
  Meta: 'Meta',
};
const ARIA_KEYS: Record<string, string> = {
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  Space: 'Space',
};

/** The chord in `aria-keyshortcuts` syntax (`Control+Shift+P`, `Meta+,`). */
export function ariaChord(chord: string): string {
  const parts = chord.split('+');
  const key = parts.pop() ?? '';
  const mods = MOD_ORDER.filter((m) => parts.includes(m)).map((m) => ARIA_MODS[m]);
  return [...mods, ARIA_KEYS[key] ?? KEY_TEXT[key] ?? key].join('+');
}
