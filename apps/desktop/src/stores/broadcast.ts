import { create } from 'zustand';

import { api } from '../ipc/api';
import { describeError } from '../ipc/errors';
import { toast } from './toasts';

/**
 * Broadcast mode (spec §2 item 14): off by default, never persisted. Input
 * typed into one of the selected sessions goes to all of them.
 */
interface BroadcastState {
  ids: string[];
  /** Picker dialog. */
  picking: boolean;
  setPicking: (open: boolean) => void;
  enable: (ids: string[]) => void;
  disable: () => void;
  /** A session went away. */
  drop: (id: string) => void;
}

export const useBroadcast = create<BroadcastState>((set, get) => ({
  ids: [],
  picking: false,
  setPicking: (picking) => set({ picking }),
  enable: (ids) => set({ ids: [...new Set(ids)], picking: false }),
  disable: () => set({ ids: [] }),
  drop: (id) => {
    const ids = get().ids.filter((x) => x !== id);
    // One session left is not a broadcast any more.
    set({ ids: ids.length >= 2 ? ids : [] });
    if (get().ids.length === 0 && ids.length === 1)
      toast.info('Broadcast выключен: осталась одна сессия');
  },
}));

export function isBroadcasting(sessionId: string): boolean {
  const ids = useBroadcast.getState().ids;
  return ids.length > 0 && ids.includes(sessionId);
}

/**
 * Where terminal input goes. Text typed into a broadcast member reaches every
 * member; binary input (mouse reports) only ever goes to its own session.
 */
export async function routeInput(sessionId: string, data: string, binary: boolean): Promise<void> {
  if (binary || !isBroadcasting(sessionId)) return api.sessionWrite(sessionId, data, binary);
  const ids = useBroadcast.getState().ids;
  const results = await api.sessionBroadcast(ids, data);
  const failed = results.filter((r) => r.error);
  for (const r of failed) {
    if (r.error?.code === 'not_found') useBroadcast.getState().drop(r.id);
  }
  const own = failed.find((r) => r.id === sessionId);
  if (own?.error) throw own.error;
  if (failed.length)
    toast.error(
      `Broadcast: ${failed.length} сесс. не приняли ввод — ${describeError(failed[0]?.error)}`,
    );
}
