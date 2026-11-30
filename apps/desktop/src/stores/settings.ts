import { create } from 'zustand';
import type { Settings } from '@jafari-nexus/shared-types';

import { api } from '../ipc/api';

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
