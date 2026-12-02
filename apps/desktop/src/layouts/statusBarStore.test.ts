import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setOsForTesting } from '../app/platform';
import {
  defaultStatusBarVisible,
  resetStatusBarForTesting,
  STATUS_BAR_KEY,
  useStatusBar,
} from './statusBarStore';

describe('status bar visibility', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    setOsForTesting(null);
    localStorage.clear();
    resetStatusBarForTesting();
  });

  it('is hidden by default on macOS, shown on Windows and Linux', () => {
    expect(defaultStatusBarVisible('macos')).toBe(false);
    expect(defaultStatusBarVisible('windows')).toBe(true);
    expect(defaultStatusBarVisible('linux')).toBe(true);
    setOsForTesting('macos');
    resetStatusBarForTesting();
    expect(useStatusBar.getState().visible).toBe(false);
    setOsForTesting('linux');
    resetStatusBarForTesting();
    expect(useStatusBar.getState().visible).toBe(true);
  });

  it('keeps the choice for the next start, over the platform default', () => {
    setOsForTesting('macos');
    resetStatusBarForTesting();
    useStatusBar.getState().toggle();
    expect(useStatusBar.getState().visible).toBe(true);
    expect(localStorage.getItem(STATUS_BAR_KEY)).toBe('1');
    resetStatusBarForTesting();
    expect(useStatusBar.getState().visible).toBe(true);
    useStatusBar.getState().toggle();
    expect(localStorage.getItem(STATUS_BAR_KEY)).toBe('0');
    setOsForTesting('windows');
    resetStatusBarForTesting();
    expect(useStatusBar.getState().visible).toBe(false);
  });
});
