import { create } from 'zustand';
import type { TunnelProfile, TunnelStatus } from '@jafari-terminal/shared-types';

import { onTunnelChanged } from '../app/notices';
import { api } from '../ipc/api';

interface TunnelsState {
  tunnels: TunnelProfile[];
  statuses: Record<string, TunnelStatus>;
  load: () => Promise<void>;
  applyStatus: (s: TunnelStatus) => void;
}

export const useTunnels = create<TunnelsState>((set, get) => ({
  tunnels: [],
  statuses: {},
  load: async () => {
    const [tunnels, statuses] = await Promise.all([api.tunnelsList(), api.tunnelStatuses()]);
    set({ tunnels, statuses: Object.fromEntries(statuses.map((s) => [s.id, s])) });
  },
  applyStatus: (s) => {
    const prev = get().statuses[s.id];
    // A stop resets the revision; otherwise drop stale snapshots.
    if (prev && s.state !== 'stopped' && s.revision < prev.revision) return;
    set((st) => ({ statuses: { ...st.statuses, [s.id]: s } }));
    onTunnelChanged(prev, s, get().tunnels.find((t) => t.id === s.id)?.name);
  },
}));
