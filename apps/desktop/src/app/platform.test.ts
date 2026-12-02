import { afterEach, describe, expect, it } from 'vitest';

import * as platform from './platform';
import {
  applyPlatformAttributes,
  ariaChord,
  detectOs,
  formatChord,
  setOsForTesting,
} from './platform';

afterEach(() => setOsForTesting(null));

describe('platform', () => {
  it('detects the OS from the WebView user agent', () => {
    expect(
      detectOs(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
      ),
    ).toBe('macos');
    expect(
      detectOs(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toBe('windows');
    expect(
      detectOs('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)'),
    ).toBe('linux');
    expect(detectOs('')).toBe('linux');
    // jsdom on a Mac says "darwin": tests stay on the Linux defaults.
    expect(detectOs('Mozilla/5.0 (darwin) AppleWebKit/537.36 (KHTML, like Gecko) jsdom/26')).toBe(
      'linux',
    );
  });

  it('can be overridden in tests (live bindings)', () => {
    setOsForTesting('macos');
    expect(platform.OS).toBe('macos');
    expect(platform.isMac).toBe(true);
    expect(platform.dialogActionFirst).toBe(false);
    setOsForTesting('windows');
    expect(platform.isMac).toBe(false);
    expect(platform.dialogActionFirst).toBe(true);
    setOsForTesting('linux');
    expect(platform.dialogActionFirst).toBe(false);
  });

  it('writes chords the platform way', () => {
    expect(formatChord('Shift+Meta+P', 'macos')).toBe('⇧⌘P');
    // HIG order whatever the stored order.
    expect(formatChord('Meta+Shift+Alt+Ctrl+K', 'macos')).toBe('⌃⌥⇧⌘K');
    expect(formatChord('Meta+Comma', 'macos')).toBe('⌘,');
    expect(formatChord('Shift+Meta+BracketRight', 'macos')).toBe('⇧⌘]');
    expect(formatChord('Ctrl+Tab', 'macos')).toBe('⌃⇥');
    expect(formatChord('Alt+Meta+Left', 'macos')).toBe('⌥⌘←');
    expect(formatChord('Ctrl+Shift+P', 'linux')).toBe('Ctrl+Shift+P');
    expect(formatChord('Ctrl+Equal', 'windows')).toBe('Ctrl+=');
    expect(formatChord('Alt+Shift+Left', 'linux')).toBe('Alt+Shift+←');
    expect(formatChord('Meta+T', 'windows')).toBe('Win+T');
    expect(formatChord('Meta+T', 'linux')).toBe('Super+T');
    setOsForTesting('macos');
    expect(formatChord('Ctrl+Shift+T')).toBe('⌃⇧T');
  });

  it('builds aria-keyshortcuts values', () => {
    expect(ariaChord('Ctrl+Shift+1')).toBe('Control+Shift+1');
    expect(ariaChord('Alt+Meta+1')).toBe('Alt+Meta+1');
    expect(ariaChord('Meta+Comma')).toBe('Meta+,');
    expect(ariaChord('Alt+Left')).toBe('Alt+ArrowLeft');
  });

  it('marks <html> with the OS', () => {
    setOsForTesting('windows');
    applyPlatformAttributes();
    expect(document.documentElement.dataset.os).toBe('windows');
  });
});
