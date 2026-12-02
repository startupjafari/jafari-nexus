import { emit } from '@tauri-apps/api/event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, describe, expect, it } from 'vitest';

import { IpcError } from '../ipc/errors';
import {
  AUX_PANE_EVENT,
  onPaneRequest,
  openAuxWindow,
  requestedPane,
  windowRole,
} from './auxWindows';

describe('auxiliary windows', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__JAFARI_TERMINAL_AUX_PANE__;
    delete document.documentElement.dataset.theme;
  });

  it('picks the root by the window label', () => {
    expect(windowRole('main')).toBe('main');
    expect(windowRole('settings')).toBe('settings');
    expect(windowRole('diagnostics')).toBe('diagnostics');
    expect(windowRole('untrusted')).toBe('main');
  });

  it('asks the core for the window, with the pane and the theme shown now', async () => {
    const calls: { cmd: string; args: unknown }[] = [];
    mockIPC((cmd, args) => {
      calls.push({ cmd, args });
      return null;
    });
    document.documentElement.dataset.theme = 'light';
    await openAuxWindow('settings', 'hotkeys');
    document.documentElement.dataset.theme = 'dark';
    await openAuxWindow('diagnostics');
    expect(calls).toEqual([
      { cmd: 'app_open_window', args: { kind: 'settings', pane: 'hotkeys', dark: false } },
      { cmd: 'app_open_window', args: { kind: 'diagnostics', pane: null, dark: true } },
    ]);
  });

  it('passes on a refusal as a typed error', async () => {
    mockIPC(() => {
      throw { code: 'validation.invalid', message: 'invalid pane' };
    });
    await expect(openAuxWindow('settings', 'Bad')).rejects.toBeInstanceOf(IpcError);
  });

  it('reads the pane the core set before the page ran', () => {
    expect(requestedPane()).toBeNull();
    (window as unknown as Record<string, unknown>).__JAFARI_TERMINAL_AUX_PANE__ = 'security';
    expect(requestedPane()).toBe('security');
    (window as unknown as Record<string, unknown>).__JAFARI_TERMINAL_AUX_PANE__ = 7;
    expect(requestedPane()).toBeNull();
  });

  it('hears pane requests while open, until stopped', async () => {
    mockIPC(() => null, { shouldMockEvents: true });
    const seen: string[] = [];
    const stop = onPaneRequest((p) => seen.push(p));
    await new Promise((r) => setTimeout(r, 0));
    await emit(AUX_PANE_EVENT, 'hotkeys');
    expect(seen).toEqual(['hotkeys']);
    stop();
    await new Promise((r) => setTimeout(r, 0));
    await emit(AUX_PANE_EVENT, 'logs');
    expect(seen).toEqual(['hotkeys']);
  });
});
