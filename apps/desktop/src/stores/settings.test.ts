import { emit } from '@tauri-apps/api/event';
import { describe, expect, it } from 'vitest';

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
