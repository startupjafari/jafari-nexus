import { create } from 'zustand';
import type { Settings } from '@jafari-terminal/shared-types';

import { api } from '../ipc/api';
import { onCoreEvent } from '../ipc/events';

interface SettingsState {
  settings: Settings | null;
  load: () => Promise<void>;
  save: (patch: Partial<Settings>) => Promise<void>;
}

export const useSettings = create<SettingsState>((set, get) => ({
  settings: null,
  load: async () => set({ settings: await api.settingsGet() }),
  save: async (patch) => {
    const current = get().settings ?? (await api.settingsGet());
    set({ settings: await api.settingsSave({ ...current, ...patch }) });
  },
}));

/**
 * Keeps this window's copy of the settings current. Every save goes through
 * the core, which announces `settingsChanged` to every window (the core-event
 * relay emits to all WebViews), so a change made in the Settings window
 * reaches the main window — and the other way round (⌘+ zooms the terminal
 * font while Settings is open) — at once. The main window does this in
 * `App`'s core-event switch; the auxiliary windows call this. Returns the
 * stop function.
 */
export function startSettingsSync(onError: (e: unknown) => void = () => {}): () => void {
  const stop = onCoreEvent((event) => {
    if (event.type === 'settingsChanged') useSettings.getState().load().catch(onError);
  });
  return () => {
    stop.then((f) => f()).catch(() => {});
  };
}
