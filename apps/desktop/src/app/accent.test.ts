import { mockIPC } from '@tauri-apps/api/mocks';
import type { Settings, SystemAccent } from '@jafari-terminal/shared-types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useSettings } from '../stores/settings';
import {
  ACCENT_CACHE_KEY,
  ACCENT_PROPERTIES,
  accentTokens,
  applyAccent,
  cachedAccent,
  contrast,
  fromOklch,
  luminance,
  MIN_TEXT_CONTRAST,
  MIN_UI_CONTRAST,
  ON_ACCENT,
  parseHex,
  parseOklchCss,
  startSystemAccent,
  toOklch,
  type Rgb,
  type ThemeName,
} from './accent';
import { applyInitialAppearance } from './appearance';

const rgbOf = (css: string): Rgb => fromOklch(parseOklchCss(css)!);

/** index.css: --background and --sidebar (light), --background and --card (dark). */
const SURFACES: Record<ThemeName, Rgb[]> = {
  light: [rgbOf('oklch(1 0 0)'), rgbOf('oklch(0.985 0 0)')],
  dark: [rgbOf('oklch(0.177 0.009 264.3)'), rgbOf('oklch(0.214 0.019 266.1)')],
};

/** What the core sends on each platform (crates/jafari-core platform/accent.rs). */
const PLATFORM: Record<string, SystemAccent> = {
  macGraphite: { light: '#8e8e93', dark: '#98989d' },
  macRed: { light: '#ff3b30', dark: '#ff453a' },
  macOrange: { light: '#ff9500', dark: '#ff9f0a' },
  macYellow: { light: '#ffcc00', dark: '#ffd60a' },
  macGreen: { light: '#28cd41', dark: '#32d74b' },
  macBlue: { light: '#007aff', dark: '#0a84ff' },
  macPurple: { light: '#af52de', dark: '#bf5af2' },
  macPink: { light: '#ff2d55', dark: '#ff375f' },
  windowsBlue: { light: '#0067c0', dark: '#4cc2ff' },
  gnomeTeal: { light: '#2190a4', dark: '#2190a4' },
  gnomeYellow: { light: '#c88800', dark: '#c88800' },
  gnomeSlate: { light: '#6f8396', dark: '#6f8396' },
};

describe('colour math', () => {
  it('parses #rrggbb only', () => {
    expect(parseHex('#ffffff')).toEqual([1, 1, 1]);
    expect(parseHex('#0078D4')).toEqual([0, 0x78 / 255, 0xd4 / 255]);
    for (const bad of ['fff', '#fff', '#12345', '#1234567', 'red', '#gggggg', '']) {
      expect(parseHex(bad), bad).toBeNull();
    }
  });

  it('measures WCAG luminance and contrast', () => {
    expect(luminance([1, 1, 1])).toBeCloseTo(1, 6);
    expect(luminance([0, 0, 0])).toBe(0);
    expect(contrast([1, 1, 1], [0, 0, 0])).toBeCloseTo(21, 6);
    expect(contrast([0, 0, 0], [1, 1, 1])).toBeCloseTo(21, 6);
    expect(contrast([0.5, 0.2, 0.9], [0.5, 0.2, 0.9])).toBe(1);
    // #767676 on white: the classic 4.54:1.
    expect(contrast(parseHex('#767676')!, [1, 1, 1])).toBeCloseTo(4.54, 2);
  });

  it('converts sRGB to OKLCH and back', () => {
    const white = toOklch([1, 1, 1]);
    expect(white.l).toBeCloseTo(1, 4);
    expect(white.c).toBeLessThan(1e-4);
    // Tailwind's blue-600: #155dfc = oklch(0.546 0.245 262.881).
    const blue = toOklch(parseHex('#155dfc')!);
    expect(blue.l).toBeCloseTo(0.546, 2);
    expect(blue.c).toBeCloseTo(0.245, 2);
    expect(blue.h).toBeCloseTo(262.9, 0);
    // The brand blue of index.css survives a round trip.
    const brand = toOklch(rgbOf('oklch(0.546 0.215 262.9)'));
    expect(brand.l).toBeCloseTo(0.546, 3);
    expect(brand.c).toBeCloseTo(0.215, 3);
    expect(brand.h).toBeCloseTo(262.9, 1);
    for (const hex of ['#0078d4', '#ff9500', '#2190a4', '#8e8e93', '#000000']) {
      const rgb = parseHex(hex)!;
      fromOklch(toOklch(rgb)).forEach((c, i) => expect(c).toBeCloseTo(rgb[i]!, 5));
    }
  });
});

describe('accent tokens', () => {
  /** Every guarantee of `accentTokens`, measured on what CSS gets. */
  function expectSafe(hex: string, theme: ThemeName) {
    const t = accentTokens(hex, theme);
    expect(t, `${hex} ${theme}`).not.toBeNull();
    const primary = rgbOf(t!.primary);
    const text = rgbOf(t!.primaryForeground);
    expect(contrast(primary, text), `${hex} ${theme} text`).toBeGreaterThanOrEqual(
      MIN_TEXT_CONTRAST,
    );
    for (const s of SURFACES[theme]) {
      expect(contrast(primary, s), `${hex} ${theme} surface`).toBeGreaterThanOrEqual(
        MIN_UI_CONTRAST,
      );
    }
    expect(t!.ring).toBe(t!.primary);
    expect([ON_ACCENT.white, ON_ACCENT.ink]).toContain(t!.primaryForeground);
    // Same hue: only lightness (and chroma, to stay in sRGB) moves.
    const source = toOklch(parseHex(hex)!);
    if (source.c > 0.02) {
      const h = parseOklchCss(t!.primary)!.h;
      expect(Math.abs(h - source.h), `${hex} hue`).toBeLessThanOrEqual(0.1);
    }
    return t!;
  }

  it('keeps 4.5:1 text and 3:1 against the window for every platform accent', () => {
    for (const accent of Object.values(PLATFORM)) {
      expectSafe(accent.light, 'light');
      expectSafe(accent.dark, 'dark');
    }
  });

  it('keeps them for any colour', () => {
    // Deterministic spread over the sRGB cube.
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const hex = () =>
      '#' +
      Array.from({ length: 3 }, () =>
        Math.floor(next() * 256)
          .toString(16)
          .padStart(2, '0'),
      ).join('');
    for (let i = 0; i < 300; i++) {
      const h = hex();
      expectSafe(h, 'light');
      expectSafe(h, 'dark');
    }
    for (const h of ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00']) {
      expectSafe(h, 'light');
      expectSafe(h, 'dark');
    }
  });

  it('leaves a colour that is already safe alone', () => {
    // Windows' own light-theme variant (Dark1) with white text.
    const win = expectSafe('#0067c0', 'light');
    expect(parseOklchCss(win.primary)!.l).toBeCloseTo(toOklch(parseHex('#0067c0')!).l, 3);
    expect(win.primaryForeground).toBe(ON_ACCENT.white);
    // Windows' dark-theme variant (Light2) is pale: near-black text, like WinUI.
    const pale = expectSafe('#4cc2ff', 'dark');
    expect(parseOklchCss(pale.primary)!.l).toBeCloseTo(toOklch(parseHex('#4cc2ff')!).l, 3);
    expect(pale.primaryForeground).toBe(ON_ACCENT.ink);
  });

  it('prefers white text a shade deeper, near-black where that would take too much', () => {
    for (const [hex, theme] of [
      ['#007aff', 'light'],
      ['#0a84ff', 'dark'],
      ['#3584e4', 'dark'],
    ] as const) {
      const t = expectSafe(hex, theme);
      expect(t.primaryForeground, hex).toBe(ON_ACCENT.white);
      const shift = toOklch(parseHex(hex)!).l - parseOklchCss(t.primary)!.l;
      expect(shift, hex).toBeGreaterThan(0);
      expect(shift, hex).toBeLessThanOrEqual(0.1);
    }
    // Yellow on white must get much darker for 3:1; it keeps dark text.
    expect(expectSafe('#ffcc00', 'light').primaryForeground).toBe(ON_ACCENT.ink);
    expect(expectSafe('#ffd60a', 'dark').primaryForeground).toBe(ON_ACCENT.ink);
  });

  it('refuses what is not a colour', () => {
    expect(accentTokens('blue', 'light')).toBeNull();
    expect(accentTokens('', 'dark')).toBeNull();
  });
});

describe('applying the accent', () => {
  let root: HTMLElement;
  beforeEach(() => {
    root = document.createElement('html');
  });

  it('overrides the primary, focus and sidebar tokens for the theme shown', () => {
    applyAccent(PLATFORM.macRed!, root);
    const light = accentTokens('#ff3b30', 'light')!;
    expect(root.style.getPropertyValue('--primary')).toBe(light.primary);
    expect(root.style.getPropertyValue('--primary-foreground')).toBe(light.primaryForeground);
    expect(root.style.getPropertyValue('--ring')).toBe(light.ring);
    expect(root.style.getPropertyValue('--sidebar-primary')).toBe(light.primary);
    expect(root.style.getPropertyValue('--sidebar-primary-foreground')).toBe(
      light.primaryForeground,
    );
    expect(root.style.getPropertyValue('--sidebar-ring')).toBe(light.ring);
    expect(root.dataset.accent).toBe('system');

    root.classList.add('dark');
    applyAccent(PLATFORM.macRed!, root);
    expect(root.style.getPropertyValue('--primary')).toBe(accentTokens('#ff453a', 'dark')!.primary);
  });

  it('takes every override off for null', () => {
    applyAccent(PLATFORM.gnomeTeal!, root);
    applyAccent(null, root);
    for (const p of ACCENT_PROPERTIES) expect(root.style.getPropertyValue(p), p).toBe('');
    expect(root.dataset.accent).toBeUndefined();
  });

  it('ignores a malformed accent', () => {
    applyAccent({ light: 'red', dark: '#nothex' }, root);
    expect(root.style.getPropertyValue('--primary')).toBe('');
  });
});

describe('following the setting and the OS', () => {
  let root: HTMLElement;
  let stop: () => void = () => {};
  let answers: (SystemAccent | null | Error)[];
  let asked: number;
  const query = () => {
    asked++;
    const a = answers.shift() ?? null;
    return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
  };
  const setting = (useSystemAccent: boolean) =>
    useSettings.setState({ settings: { theme: 'dark', useSystemAccent } as Settings });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const primary = () => root.style.getPropertyValue('--primary');

  beforeEach(() => {
    localStorage.clear();
    useSettings.setState({ settings: null });
    root = document.createElement('html');
    answers = [];
    asked = 0;
  });
  afterEach(() => {
    stop();
    useSettings.setState({ settings: null });
    localStorage.clear();
  });

  it('asks the OS only when the option is on, and on focus', async () => {
    stop = startSystemAccent(root, query);
    setting(false);
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(asked).toBe(0);
    expect(primary()).toBe('');

    answers = [PLATFORM.macGreen!];
    setting(true);
    await flush();
    expect(asked).toBe(1);
    expect(primary()).toBe(accentTokens('#28cd41', 'light')!.primary);
    expect(cachedAccent()).toEqual(PLATFORM.macGreen);

    // The user picked another accent in the OS and came back.
    answers = [PLATFORM.macPurple!];
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(asked).toBe(2);
    expect(primary()).toBe(accentTokens('#af52de', 'light')!.primary);

    // Off: the brand blue at once, nothing remembered.
    setting(false);
    expect(primary()).toBe('');
    expect(root.dataset.accent).toBeUndefined();
    expect(localStorage.getItem(ACCENT_CACHE_KEY)).toBeNull();
  });

  it('repaints for the theme when it switches', async () => {
    answers = [PLATFORM.windowsBlue!];
    setting(true);
    stop = startSystemAccent(root, query);
    await flush();
    expect(primary()).toBe(accentTokens('#0067c0', 'light')!.primary);
    root.classList.add('dark');
    await flush();
    expect(primary()).toBe(accentTokens('#4cc2ff', 'dark')!.primary);
    expect(root.style.getPropertyValue('--primary-foreground')).toBe(ON_ACCENT.ink);
  });

  it('keeps the brand blue where the OS has no accent (macOS «Multicolor»)', async () => {
    answers = [null];
    setting(true);
    stop = startSystemAccent(root, query);
    await flush();
    expect(asked).toBe(1);
    expect(primary()).toBe('');
    expect(cachedAccent()).toBeNull();
  });

  it('keeps what is shown when the core cannot answer', async () => {
    answers = [PLATFORM.gnomeSlate!, new Error('ipc down')];
    setting(true);
    stop = startSystemAccent(root, query);
    await flush();
    const shown = primary();
    expect(shown).not.toBe('');
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(asked).toBe(2);
    expect(primary()).toBe(shown);
  });

  it('paints the cached accent before the settings arrive', async () => {
    localStorage.setItem(ACCENT_CACHE_KEY, JSON.stringify(PLATFORM.macPink));
    stop = startSystemAccent(root, query);
    expect(primary()).toBe(accentTokens('#ff2d55', 'light')!.primary);
    // Settings say it was turned off meanwhile.
    setting(false);
    await flush();
    expect(primary()).toBe('');
    expect(asked).toBe(0);
  });

  it('ignores a damaged cache', () => {
    localStorage.setItem(ACCENT_CACHE_KEY, '{"light":"url(x)","dark":"#000000"}');
    expect(cachedAccent()).toBeNull();
    localStorage.setItem(ACCENT_CACHE_KEY, 'not json');
    expect(cachedAccent()).toBeNull();
  });

  it('stops listening when stopped', async () => {
    setting(true);
    answers = [PLATFORM.macBlue!];
    stop = startSystemAccent(root, query);
    await flush();
    stop();
    window.dispatchEvent(new Event('focus'));
    setting(false);
    await flush();
    expect(asked).toBe(1);
    expect(primary()).not.toBe('');
  });

  it('asks the core over IPC by default, from the window entry', async () => {
    const calls: string[] = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      return cmd === 'system_accent' ? PLATFORM.gnomeTeal : null;
    });
    setting(true);
    applyInitialAppearance(root);
    await flush();
    expect(calls).toEqual(['system_accent']);
    expect(root.dataset.accent).toBe('system');
    expect(root.style.getPropertyValue('--ring')).toBe(accentTokens('#2190a4', 'light')!.ring);
    // The next window's entry replaces this controller; stop it here.
    stop = startSystemAccent(document.createElement('html'), query);
  });
});
