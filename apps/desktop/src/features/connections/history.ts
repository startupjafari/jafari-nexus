import { create } from 'zustand';
import type { HistoryEntry, SshProfile } from '@jafari-terminal/shared-types';

import { api } from '../../ipc/api';

/** How many entries the history view lists (newest first). */
export const HISTORY_LIMIT = 200;

/**
 * Connection history, shared by the history view and the sidebar's НЕДАВНИЕ:
 * a reload or a clear in one shows in the other.
 */
interface HistoryState {
  /** Null until the first load. */
  rows: HistoryEntry[] | null;
  /** When `rows` arrived ("now" for sessions still connected). */
  loadedAt: number;
  load: () => Promise<void>;
  clear: () => Promise<void>;
}

let seq = 0;

export const useHistory = create<HistoryState>((set, get) => ({
  rows: null,
  loadedAt: 0,
  load: async () => {
    // The last request wins when reloads cross in flight.
    const mine = ++seq;
    const rows = await api.historyList(HISTORY_LIMIT);
    if (mine === seq) set({ rows, loadedAt: Date.now() });
  },
  clear: async () => {
    await api.historyClear();
    await get().load();
  },
}));

/**
 * The latest connections to servers that still exist, one per server, newest
 * first (the sidebar's НЕДАВНИЕ, the palette's «Недавние»).
 */
export function recentConnections(
  rows: readonly HistoryEntry[],
  profiles: readonly SshProfile[],
  limit = 5,
): { entry: HistoryEntry; profile: SshProfile }[] {
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const out: { entry: HistoryEntry; profile: SshProfile }[] = [];
  for (const entry of [...rows].sort((a, b) => b.startedAt - a.startedAt)) {
    const profile = entry.profileId ? byId.get(entry.profileId) : undefined;
    if (!profile || seen.has(profile.id)) continue;
    seen.add(profile.id);
    out.push({ entry, profile });
    if (out.length >= limit) break;
  }
  return out;
}
