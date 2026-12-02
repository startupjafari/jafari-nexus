import { emit } from '@tauri-apps/api/event';
import { describe, expect, it, vi } from 'vitest';

import { api } from '../ipc/api';
import { CORE_EVENT } from '../ipc/events';
import { installFakeCore } from '../test/fakeCore';
import { startSettingsSync, useSettings } from './settings';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('settings across windows', () => {
  it('reloads when the core says another window saved them, until stopped', async () => {
    const core = installFakeCore();
    await useSettings.getState().load();
    const stop = startSettingsSync();
    await tick();
    // Saved elsewhere (the other window): the core holds the new value.
    await api.settingsSave({ ...core.settings(), theme: 'light' });
    expect(useSettings.getState().settings?.theme).toBe('dark');
    await emit(CORE_EVENT, { type: 'settingsChanged' });
    await tick();
    expect(useSettings.getState().settings?.theme).toBe('light');
    // Other events do not reload.
    const loads = () => core.calls.filter((c) => c.cmd === 'settings_get').length;
    const before = loads();
    await emit(CORE_EVENT, { type: 'groupsChanged' });
    await tick();
    expect(loads()).toBe(before);
    stop();
    await tick();
    await api.settingsSave({ ...core.settings(), theme: 'system' });
    await emit(CORE_EVENT, { type: 'settingsChanged' });
    await tick();
    expect(useSettings.getState().settings?.theme).toBe('light');
  });
});

describe('saving settings', () => {
  it('two quick changes to one group both land (nested patches merge when saved)', async () => {
    const core = installFakeCore();
    await useSettings.getState().load();
    const save = useSettings.getState().save;
    // Neither waits for the other: a toggle, then ⌘+ right after.
    await Promise.all([
      save({ terminal: { cursorBlink: false } }),
      save({ terminal: { fontSize: 15 } }),
    ]);
    expect(core.settings().terminal).toMatchObject({ cursorBlink: false, fontSize: 15 });
    expect(useSettings.getState().settings?.terminal).toMatchObject({
      cursorBlink: false,
      fontSize: 15,
    });
    await Promise.all([
      save({ sessionLogging: { autoLog: true } }),
      save({ sessionLogging: { keepFiles: 7 } }),
      save({ theme: 'light' }),
    ]);
    expect(core.settings()).toMatchObject({
      theme: 'light',
      sessionLogging: { autoLog: true, keepFiles: 7, maxFileMib: 10, stripAnsi: true },
    });
  });

  it('a reload that answers while a save runs does not show the older settings', async () => {
    const core = installFakeCore();
    await useSettings.getState().load();
    const saved = useSettings.getState().save({ theme: 'light' });
    // The reload asked before the save reached the core: it would show dark.
    const reload = useSettings.getState().load();
    await Promise.all([saved, reload]);
    expect(core.settings().theme).toBe('light');
    expect(useSettings.getState().settings?.theme).toBe('light');
  });

  it('a refused save keeps what the core holds and rejects', async () => {
    installFakeCore();
    await useSettings.getState().load();
    const refuse = vi
      .spyOn(api, 'settingsSave')
      .mockRejectedValueOnce(new Error('terminal.fontFamily: invalid'));
    await expect(useSettings.getState().save({ terminal: { fontFamily: 'x; }' } })).rejects.toThrow(
      'invalid',
    );
    refuse.mockRestore();
    expect(useSettings.getState().settings?.terminal.fontFamily).toBe('');
    // The next save still goes through.
    await useSettings.getState().save({ terminal: { fontSize: 14 } });
    expect(useSettings.getState().settings?.terminal.fontSize).toBe(14);
  });
});
