import type { SystemAccent } from '@jafari-terminal/shared-types';

import { call } from '../ipc/api';
import { useSettings } from '../stores/settings';
import type { Os } from './platform';

/**
 * The OS accent colour as an option (Settings → Вид → «Акцентный цвет
 * системы», off by default; ADR-0017, addendum on the system accent). The
 * brand blue stays the default `--primary`. With the option on, the accent
 * the core reads from the OS (`system_accent`: Windows, macOS, GNOME 47+)
 * replaces the primary, focus and sidebar-selection tokens on <html> — in
 * every window, since `applyInitialAppearance` starts this in each. Where the
 * OS has nothing to follow (macOS «Multicolor», other desktops) the brand blue
 * stays.
 *
 * The OS colour is made safe for the theme first, like Windows and libadwaita
 * do with theirs: it is darkened (light theme) or lightened (dark theme) in
 * OKLCH until it holds 3:1 against the window surfaces (WCAG 1.4.11 — focus
 * ring, selection marks). Text on it keeps 4.5:1 (WCAG luminance): white if a
 * shade deeper gets there — the look of the platforms' filled accent buttons
 * — else near-black (yellow, light green, Windows' pale dark-theme variants).
 */

// ---- colour math -------------------------------------------------------------

/** sRGB, channels 0..1. */
export type Rgb = readonly [number, number, number];

export interface Oklch {
  l: number;
  c: number;
  h: number;
}

export type ThemeName = 'light' | 'dark';

/** `#rrggbb` → sRGB; anything else → null. */
export function parseHex(hex: string): Rgb | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** WCAG 2 relative luminance. */
export function luminance([r, g, b]: Rgb): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG 2 contrast ratio, 1..21. */
export function contrast(a: Rgb, b: Rgb): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** sRGB → OKLCH (Björn Ottosson's OKLab). */
export function toOklch(rgb: Rgb): Oklch {
  const [r, g, b] = rgb.map(toLinear) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const c = Math.hypot(A, B);
  const h = c < 1e-4 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return { l: L, c, h };
}

/** OKLCH → linear sRGB, possibly outside 0..1. */
function linearOf({ l, c, h }: Oklch): [number, number, number] {
  const A = c * Math.cos((h * Math.PI) / 180);
  const B = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m_ = (l - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s_ = (l - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
}

/** OKLCH → sRGB, clamped to the gamut. */
export function fromOklch(o: Oklch): Rgb {
  return linearOf(o).map((x) => clamp01(fromLinear(clamp01(x)))) as unknown as Rgb;
}

const inGamut = (o: Oklch) => linearOf(o).every((x) => x >= -1e-6 && x <= 1 + 1e-6);

/**
 * `l`, `h` and as much of `c` as fits sRGB, rounded the way `oklchCss` prints
 * them — so what is measured is exactly what CSS gets.
 */
function inSrgb(l: number, c: number, h: number): Oklch {
  const L = Math.round(clamp01(l) * 1000) / 1000;
  const H = Math.round(h * 10) / 10;
  let lo = 0;
  let hi = c;
  if (!inGamut({ l: L, c, h: H })) {
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut({ l: L, c: mid, h: H })) lo = mid;
      else hi = mid;
    }
    hi = lo;
  }
  return { l: L, c: Math.floor(hi * 1000) / 1000, h: H };
}

export function oklchCss({ l, c, h }: Oklch): string {
  return `oklch(${l.toFixed(3)} ${c.toFixed(3)} ${h.toFixed(1)})`;
}

/** `oklch(L C H)` as `oklchCss` prints it (tests, and the surfaces below). */
export function parseOklchCss(css: string): Oklch | null {
  const m = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(css.trim());
  if (!m) return null;
  return { l: Number(m[1]), c: Number(m[2]), h: Number(m[3]) };
}

// ---- tokens ----------------------------------------------------------------------

/** Text on the accent: white or the near-black of `--foreground` (index.css). */
export const ON_ACCENT = { white: 'oklch(1 0 0)', ink: 'oklch(0.145 0 0)' } as const;
const WHITE: Rgb = [1, 1, 1];
const INK = fromOklch(parseOklchCss(ON_ACCENT.ink)!);

/**
 * Where the accent is drawn: `--background` and `--sidebar` (light),
 * `--background` and `--card`/`--sidebar` (dark) from index.css. Keep in step
 * with the tokens there.
 */
const SURFACES: Record<ThemeName, readonly Rgb[]> = {
  light: ['oklch(1 0 0)', 'oklch(0.985 0 0)'].map((s) => fromOklch(parseOklchCss(s)!)),
  dark: ['oklch(0.177 0.009 264.3)', 'oklch(0.214 0.019 266.1)'].map((s) =>
    fromOklch(parseOklchCss(s)!),
  ),
};

/** WCAG 1.4.3 (text) and 1.4.11 (focus ring, selected marks). */
export const MIN_TEXT_CONTRAST = 4.5;
export const MIN_UI_CONTRAST = 3;

export interface AccentTokens {
  primary: string;
  primaryForeground: string;
  ring: string;
}

/** OKLCH lightness step of the search below. */
const STEP = 0.005;
/**
 * How much deeper than the OS colour (OKLCH L) the accent may get to carry
 * white text. Filled accent buttons on macOS, Windows (light theme) and GNOME
 * have white text; a shade deeper keeps that look at 4.5:1. Beyond it —
 * yellow, light green, Windows' pale dark-theme variants — near-black text,
 * as Windows does.
 */
const WHITE_TEXT_SHIFT = 0.1;

/** The accent made safe for `theme` (see the module comment); null for a bad colour. */
export function accentTokens(hex: string, theme: ThemeName): AccentTokens | null {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  const source = toOklch(rgb);
  const at = (l: number) => {
    const o = inSrgb(l, source.c, source.h);
    return { o, rgb: fromOklch(o) };
  };
  const onSurfaces = (x: Rgb) => SURFACES[theme].every((s) => contrast(x, s) >= MIN_UI_CONTRAST);
  const done = (o: Oklch, text: string): AccentTokens => {
    const css = oklchCss(o);
    return { primary: css, primaryForeground: text, ring: css };
  };
  // Away from the surfaces until 3:1: darker in the light theme, lighter in
  // the dark one.
  const away = theme === 'light' ? -STEP : STEP;
  let base = source.l;
  for (let i = 0; i < 200 && !onSurfaces(at(base).rgb); i++) base += away;
  // White text if a shade deeper than the OS colour gets there (still 3:1).
  const deepest = Math.min(base, source.l - WHITE_TEXT_SHIFT);
  for (let l = base; l >= deepest - 1e-9; l -= STEP) {
    const x = at(l);
    if (!onSurfaces(x.rgb)) break;
    if (contrast(x.rgb, WHITE) >= MIN_TEXT_CONTRAST) return done(x.o, ON_ACCENT.white);
  }
  // Else near-black text; moving on away from the surfaces until one fits.
  for (let l = base, i = 0; i <= 200; l += away, i++) {
    const x = at(l);
    if (contrast(x.rgb, INK) >= MIN_TEXT_CONTRAST) return done(x.o, ON_ACCENT.ink);
    if (contrast(x.rgb, WHITE) >= MIN_TEXT_CONTRAST) return done(x.o, ON_ACCENT.white);
  }
  return null;
}

/** The tokens the accent replaces on <html>, in both themes. */
export const ACCENT_PROPERTIES = [
  '--primary',
  '--primary-foreground',
  '--ring',
  '--sidebar-primary',
  '--sidebar-primary-foreground',
  '--sidebar-ring',
] as const;

/**
 * Puts `accent` on `root` for the theme it shows now (`.dark`), or takes the
 * overrides off (`null`). Inline custom properties beat both `:root` and
 * `.dark`; `data-accent="system"` marks the state. The live controller below
 * repaints when the theme class changes.
 */
export function applyAccent(
  accent: SystemAccent | null,
  root: HTMLElement = document.documentElement,
) {
  const theme: ThemeName = root.classList.contains('dark') ? 'dark' : 'light';
  const t = accent ? accentTokens(accent[theme], theme) : null;
  if (!t) {
    for (const p of ACCENT_PROPERTIES) root.style.removeProperty(p);
    delete root.dataset.accent;
    return;
  }
  const values: Record<(typeof ACCENT_PROPERTIES)[number], string> = {
    '--primary': t.primary,
    '--primary-foreground': t.primaryForeground,
    '--ring': t.ring,
    '--sidebar-primary': t.primary,
    '--sidebar-primary-foreground': t.primaryForeground,
    '--sidebar-ring': t.ring,
  };
  for (const p of ACCENT_PROPERTIES) root.style.setProperty(p, values[p]);
  root.dataset.accent = 'system';
}

// ---- the setting -------------------------------------------------------------------

export const SYSTEM_ACCENT_LABEL = 'Акцентный цвет системы';

/** The setting's hint: where the colour comes from on this OS, and when it does not. */
export function systemAccentHint(os: Os): string {
  switch (os) {
    case 'macos':
      return 'Кнопки, выделение и фокус — в цвете из Системных настроек. На macOS при выборе «Разноцветный» используется фирменный синий';
    case 'windows':
      return 'Кнопки, выделение и фокус — в цвете из «Параметры → Персонализация → Цвета»';
    case 'linux':
      return 'Кнопки, выделение и фокус — в цвете из настроек GNOME 47 и новее; в других средах остаётся фирменный синий';
  }
}

// ---- following the setting and the OS -------------------------------------------

/**
 * The accent shown last time (localStorage, shared by the windows) — painted
 * before the settings arrive, so a window with the option on does not open
 * blue and then change. Cleared when the option is turned off.
 */
export const ACCENT_CACHE_KEY = 'jafari-terminal.systemAccent';

function isAccent(v: unknown): v is SystemAccent {
  const hex = (x: unknown) => typeof x === 'string' && parseHex(x) !== null;
  return typeof v === 'object' && v !== null && 'light' in v && 'dark' in v
    ? hex(v.light) && hex(v.dark)
    : false;
}

export function cachedAccent(): SystemAccent | null {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(ACCENT_CACHE_KEY) ?? 'null');
    return isAccent(v) ? { light: v.light, dark: v.dark } : null;
  } catch {
    return null;
  }
}

function rememberAccent(accent: SystemAccent | null) {
  try {
    if (accent) localStorage.setItem(ACCENT_CACHE_KEY, JSON.stringify(accent));
    else localStorage.removeItem(ACCENT_CACHE_KEY);
  } catch {
    // Storage unavailable: the next start paints the brand blue until asked.
  }
}

let stopCurrent: (() => void) | null = null;

/**
 * This window follows the option: paints the cached accent now, then — once
 * the settings say it is on — asks the core, and asks again whenever the
 * window gets focus (the user may have changed the accent in the OS
 * meanwhile). Turning the option off removes the overrides at once. The theme
 * switching repaints the tokens for it. One controller per window: a second
 * call replaces the first. Returns the stop function.
 */
export function startSystemAccent(
  root: HTMLElement = document.documentElement,
  query: () => Promise<SystemAccent | null> = () => call<SystemAccent | null>('system_accent'),
): () => void {
  stopCurrent?.();
  let accent = cachedAccent();
  /** The setting; unknown until the settings arrive. */
  let enabled: boolean | undefined;
  let asked = 0;
  const paint = () => applyAccent(enabled === false ? null : accent, root);
  const refresh = () => {
    if (!enabled) return;
    const mine = ++asked;
    query().then(
      (answer) => {
        if (mine !== asked || !enabled) return;
        accent = isAccent(answer) ? { light: answer.light, dark: answer.dark } : null;
        rememberAccent(accent);
        paint();
      },
      // Keep what is shown; the next focus asks again.
      () => {},
    );
  };
  const follow = (on: boolean | undefined) => {
    if (on === undefined || on === enabled) return;
    enabled = on;
    if (on) {
      refresh();
      return;
    }
    asked++;
    accent = null;
    rememberAccent(null);
    paint();
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') refresh();
  };

  paint();
  follow(useSettings.getState().settings?.useSystemAccent);
  const unsubscribe = useSettings.subscribe((s) => follow(s.settings?.useSystemAccent));
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', onVisible);
  const themeWatch = new MutationObserver(paint);
  themeWatch.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] });

  const stop = () => {
    unsubscribe();
    window.removeEventListener('focus', refresh);
    document.removeEventListener('visibilitychange', onVisible);
    themeWatch.disconnect();
    asked++;
    if (stopCurrent === stop) stopCurrent = null;
  };
  stopCurrent = stop;
  return stop;
}
