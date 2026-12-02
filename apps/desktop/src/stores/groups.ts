import { create } from 'zustand';
import type { ConnectionGroup, GroupInput } from '@jafari-terminal/shared-types';

import { api } from '../ipc/api';

interface GroupsState {
  groups: ConnectionGroup[];
  loaded: boolean;
  load: () => Promise<void>;
  create: (input: GroupInput) => Promise<ConnectionGroup>;
  update: (id: string, input: GroupInput) => Promise<ConnectionGroup>;
  remove: (id: string) => Promise<void>;
  /** Moves a group one step up (-1) or down (+1). */
  move: (id: string, delta: -1 | 1) => Promise<void>;
}

export const useGroups = create<GroupsState>((set, get) => ({
  groups: [],
  loaded: false,
  load: async () => set({ groups: await api.groupsList(), loaded: true }),
  create: async (input) => {
    const g = await api.groupCreate(input);
    await get().load();
    return g;
  },
  update: async (id, input) => {
    const g = await api.groupUpdate(id, input);
    await get().load();
    return g;
  },
  remove: async (id) => {
    await api.groupDelete(id);
    set((s) => ({ groups: s.groups.filter((g) => g.id !== id) }));
  },
  move: async (id, delta) => {
    const ids = get().groups.map((g) => g.id);
    const from = ids.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    set({ groups: await api.groupsReorder(ids) });
  },
}));
