import { act } from '@testing-library/react';
import { emit } from '@tauri-apps/api/event';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import type { WindowControls } from '@jafari-terminal/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setOsForTesting, type Os } from '../app/platform';
import { buildMenuItems, type CtxCommand } from '../app/contextMenu';
import {
  captionLabel,
  DEFAULT_CONTROLS,
  dragRegion,
  isChromeInfo,
  isDragTarget,
  isWindowControls,
  MAC_TITLE_BAR_HEIGHT,
  resetWindowChromeForTesting,
  restartNeeded,
  startWindowChrome,
  titleBarHeight,
  titleBarPlan,
  TRAFFIC_LIGHTS_WIDTH,
  useWindowChrome,
  watchWindowFrame,
  WINDOW_CHROME_EVENT,
  windowChromeHint,
  windowMenu,
  type FrameSource,
} from './windowChrome';

const WIN: WindowControls = { start: [], end: ['minimize', 'maximize', 'close'] };
const GNOME: WindowControls = { start: [], end: ['close'] };
const LEFT: WindowControls = { start: ['close', 'minimize', 'maximize'], end: [] };
const WINDOWED = { maximized: false, fullscreen: false };

const plan = (
  os: Os,
  over: Partial<Parameters<typeof titleBarPlan>[0]> = {},
): ReturnType<typeof titleBarPlan> =>
  titleBarPlan({
    os,
    integrated: true,
    rail: false,
    frame: WINDOWED,
    controls: DEFAULT_CONTROLS[os],
    ...over,
  });

describe('title bar plan', () => {
  it('the system title bar: nothing of ours', () => {
    for (const os of ['macos', 'windows', 'linux'] as const) {
      expect(plan(os, { integrated: false })).toEqual({
        place: 'none',
        inset: 0,
        start: [],
        end: [],
        band: null,
        drag: false,
        outline: false,
      });
    }
  });

  it('macOS: room for the traffic lights — the sidebar band, or the row above the rail', () => {
    // Beside the full sidebar: the row has no inset, the sidebar starts with a band.
    expect(plan('macos')).toEqual({
      place: 'main',
      inset: 0,
      start: [],
      end: [],
      band: { inset: TRAFFIC_LIGHTS_WIDTH, controls: [] },
      drag: true,
      outline: false,
    });
    // Sidebar hidden or folded: the row runs across the window, after the lights.
    expect(plan('macos', { rail: true })).toMatchObject({
      place: 'full',
      inset: TRAFFIC_LIGHTS_WIDTH,
      band: null,
      end: [],
    });
    // Full screen: the lights are gone, so is their room; nothing drags.
    for (const rail of [false, true]) {
      expect(plan('macos', { rail, frame: { maximized: false, fullscreen: true } })).toMatchObject({
        inset: 0,
        band: null,
        drag: false,
      });
    }
    // Whatever the shell said about buttons: the lights are the system's.
    expect(plan('macos', { controls: WIN }).end).toEqual([]);
  });

  it('Windows: minimize, maximize, close at the end; none in full screen', () => {
    expect(plan('windows', { controls: WIN })).toEqual({
      place: 'main',
      inset: 0,
      start: [],
      end: ['minimize', 'maximize', 'close'],
      band: null,
      drag: true,
      outline: false,
    });
    expect(plan('windows', { controls: WIN, rail: true })).toMatchObject({
      place: 'full',
      inset: 0,
      end: ['minimize', 'maximize', 'close'],
    });
    expect(
      plan('windows', { controls: WIN, frame: { maximized: false, fullscreen: true } }),
    ).toMatchObject({ end: [], drag: false });
  });

  it('Linux: the desktop layout on both sides; left buttons go to the sidebar band', () => {
    expect(plan('linux', { controls: GNOME })).toMatchObject({
      place: 'main',
      start: [],
      end: ['close'],
      band: null,
      outline: true,
    });
    // close,minimize,maximize: — beside the sidebar they head the sidebar…
    expect(plan('linux', { controls: LEFT })).toMatchObject({
      place: 'main',
      start: [],
      end: [],
      band: { inset: 0, controls: ['close', 'minimize', 'maximize'] },
    });
    // …above the rail they start the row.
    expect(plan('linux', { controls: LEFT, rail: true })).toMatchObject({
      place: 'full',
      start: ['close', 'minimize', 'maximize'],
      band: null,
    });
    // The outline is for a window with edges of its own.
    expect(plan('linux', { frame: { maximized: true, fullscreen: false } }).outline).toBe(false);
    expect(
      plan('linux', { controls: LEFT, frame: { maximized: false, fullscreen: true } }),
    ).toMatchObject({ start: [], end: [], band: null, outline: false, drag: false });
  });

  it('the row is 38 px on macOS (the lights are fixed), the bar height elsewhere', () => {
    expect(titleBarHeight('macos')).toBe(`${MAC_TITLE_BAR_HEIGHT}px`);
    expect(titleBarHeight('windows')).toBe('var(--bar-height)');
    expect(titleBarHeight('linux')).toBe('var(--bar-height)');
  });
});

describe('title bar helpers', () => {
  afterEach(() => setOsForTesting(null));

  it('checks what the shell sends', () => {
    expect(isChromeInfo({ chrome: 'integrated', live: true })).toBe(true);
    expect(isChromeInfo({ chrome: 'native', live: false })).toBe(true);
    for (const bad of [null, [], {}, { chrome: 'fancy', live: true }, { chrome: 'native' }])
      expect(isChromeInfo(bad)).toBe(false);
    expect(isWindowControls({ start: [], end: ['close'] })).toBe(true);
    expect(isWindowControls({ start: ['menu'], end: [] })).toBe(false);
    expect(isWindowControls({ start: [] })).toBe(false);
    expect(isWindowControls([])).toBe(false);
  });

  it('a restart is needed only where windows cannot switch live', () => {
    const mac = { chrome: 'integrated', live: false } as const;
    expect(restartNeeded(mac, 'native')).toBe(true);
    expect(restartNeeded(mac, 'integrated')).toBe(false);
    expect(restartNeeded({ chrome: 'integrated', live: true }, 'native')).toBe(false);
    expect(restartNeeded(null, 'native')).toBe(false);
    expect(windowChromeHint('macos')).toContain('после перезапуска');
    expect(windowChromeHint('windows')).toContain('Windows');
  });

  it('names the buttons as the system does', () => {
    expect(captionLabel('minimize', 'windows', false)).toBe('Свернуть');
    expect(captionLabel('maximize', 'windows', false)).toBe('Развернуть');
    expect(captionLabel('maximize', 'windows', true)).toBe('Свернуть в окно');
    expect(captionLabel('maximize', 'linux', true)).toBe('Восстановить');
    expect(captionLabel('close', 'linux', false)).toBe('Закрыть');
  });

  it('drag regions are plain attributes Tauri reads', () => {
    expect(dragRegion(true)).toEqual({ 'data-tauri-drag-region': 'true' });
    expect(dragRegion(false)).toEqual({});
    const el = document.createElement('div');
    expect(isDragTarget(el)).toBe(false);
    el.setAttribute('data-tauri-drag-region', 'true');
    expect(isDragTarget(el)).toBe(true);
    expect(isDragTarget(null)).toBe(false);
  });

  it('the window menu minimizes, maximizes or restores, and closes through the window API', async () => {
    mockWindows('main');
    const calls: string[] = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      return null;
    });
    const labels = (items: ReturnType<typeof windowMenu>) =>
      buildMenuItems(items).map((n) => ('text' in n ? n.text : '---'));
    expect(labels(windowMenu(false))).toEqual(['Свернуть', 'Развернуть', '---', 'Закрыть']);
    expect(labels(windowMenu(true))).toEqual(['Свернуть', 'Восстановить', '---', 'Закрыть']);
    for (const item of windowMenu(false)) {
      if (item && item !== 'separator' && 'action' in item) await (item as CtxCommand).action();
    }
    expect(calls).toEqual([
      'plugin:window|minimize',
      'plugin:window|toggle_maximize',
      'plugin:window|close',
    ]);
  });
});

describe('following the shell', () => {
  beforeEach(() => {
    localStorage.clear();
    resetWindowChromeForTesting();
  });
  afterEach(() => resetWindowChromeForTesting());

  it('takes the answer, live switches and the button layout (cached for the next start)', async () => {
    mockIPC(
      (cmd) => {
        if (cmd === 'app_window_chrome') return { chrome: 'integrated', live: true };
        if (cmd === 'window_controls') return { start: ['close'], end: ['maximize'] };
        return null;
      },
      { shouldMockEvents: true },
    );
    const stop = startWindowChrome();
    await vi.waitFor(() =>
      expect(useWindowChrome.getState()).toEqual({
        info: { chrome: 'integrated', live: true },
        controls: { start: ['close'], end: ['maximize'] },
      }),
    );
    expect(JSON.parse(localStorage.getItem('jafari-terminal.windowControls')!)).toEqual({
      start: ['close'],
      end: ['maximize'],
    });
    await act(() => emit(WINDOW_CHROME_EVENT, { chrome: 'native', live: true }));
    expect(useWindowChrome.getState().info).toEqual({ chrome: 'native', live: true });
    // Junk is ignored.
    await act(() => emit(WINDOW_CHROME_EVENT, { chrome: 'sideways' }));
    expect(useWindowChrome.getState().info).toEqual({ chrome: 'native', live: true });
    stop();
  });

  it('a page reads its title bar before the first frame', async () => {
    vi.resetModules();
    (globalThis as Record<string, unknown>).__JAFARI_TERMINAL_WINDOW_CHROME__ = {
      chrome: 'integrated',
      live: false,
    };
    try {
      const fresh = await import('./windowChrome');
      expect(fresh.useWindowChrome.getState().info).toEqual({ chrome: 'integrated', live: false });
    } finally {
      delete (globalThis as Record<string, unknown>).__JAFARI_TERMINAL_WINDOW_CHROME__;
      vi.resetModules();
    }
  });
});

describe('the window frame', () => {
  afterEach(() => vi.useRealTimers());

  /** A window whose state the test sets; events are fired by hand. */
  function fakeWindow() {
    const state = { maximized: false, fullscreen: false };
    const handlers = { resized: [] as (() => void)[], focus: [] as ((f: boolean) => void)[] };
    let unlistened = 0;
    const source: FrameSource = {
      isMaximized: async () => state.maximized,
      isFullscreen: async () => state.fullscreen,
      onResized: async (h) => {
        handlers.resized.push(h);
        return () => unlistened++;
      },
      onFocusChanged: async (h) => {
        handlers.focus.push(h);
        return () => unlistened++;
      },
    };
    return { state, handlers, source, unlistened: () => unlistened };
  }

  it('reads maximize and full screen once a burst of resizes settles, and follows focus', async () => {
    vi.useFakeTimers();
    const w = fakeWindow();
    const seen: unknown[] = [];
    const stop = watchWindowFrame((p) => seen.push(p), w.source);
    await vi.runAllTimersAsync();
    expect(seen).toEqual([{ maximized: false, fullscreen: false }]);

    w.state.maximized = true;
    w.handlers.resized.forEach((h) => h());
    w.handlers.resized.forEach((h) => h());
    await vi.advanceTimersByTimeAsync(50);
    expect(seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(seen).toEqual([
      { maximized: false, fullscreen: false },
      { maximized: true, fullscreen: false },
    ]);

    w.handlers.focus.forEach((h) => h(false));
    expect(seen.at(-1)).toEqual({ focused: false });

    stop();
    await vi.runAllTimersAsync();
    expect(w.unlistened()).toBe(2);
    // Nothing after stop.
    w.handlers.focus.forEach((h) => h(true));
    expect(seen.at(-1)).toEqual({ focused: false });
  });

  it('outside the shell there is nothing to follow', () => {
    const stop = watchWindowFrame(() => {
      throw new Error('called');
    }, null);
    stop();
  });
});
