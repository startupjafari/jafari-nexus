import { create } from 'zustand';
import type {
  ConflictPolicy,
  FileEntry,
  SftpBrowser,
  TransferInfo,
} from '@jafari-nexus/shared-types';

import { onTransferChanged } from '../app/notices';
import { api } from '../ipc/api';
import { describeError, toIpcError } from '../ipc/errors';
import { toast } from './toasts';

export type Side = 'local' | 'remote';

export interface PanelState {
  path: string;
  entries: FileEntry[];
  selected: string[];
  /** Keyboard cursor (path). */
  cursor: string | null;
  loading: boolean;
  error: string | null;
}

const emptyPanel = (): PanelState => ({
  path: '',
  entries: [],
  selected: [],
  cursor: null,
  loading: false,
  error: null,
});

interface FilesState {
  browser: SftpBrowser | null;
  /** The SFTP channel was lost (SSH dropped); actions need a reopen. */
  disconnected: boolean;
  local: PanelState;
  remote: PanelState;
  transfers: Record<string, TransferInfo>;
  policy: ConflictPolicy;
  openFor: (sessionId: string) => Promise<void>;
  reopen: () => Promise<void>;
  closeBrowser: () => Promise<void>;
  initLocal: () => Promise<void>;
  navigate: (side: Side, path: string) => Promise<void>;
  refresh: (side: Side) => Promise<void>;
  select: (side: Side, path: string, mode: 'single' | 'toggle' | 'range') => void;
  setCursor: (side: Side, path: string | null) => void;
  mkdir: (side: Side, name: string) => Promise<void>;
  rename: (side: Side, path: string, name: string) => Promise<void>;
  remove: (side: Side, paths: string[]) => Promise<void>;
  chmod: (side: Side, path: string, mode: number) => Promise<void>;
  /** Copies the given paths to the other side's current directory. */
  copy: (from: Side, paths: string[]) => Promise<void>;
  uploadPaths: (paths: string[]) => Promise<void>;
  setPolicy: (p: ConflictPolicy) => void;
  applyTransfer: (t: TransferInfo) => void;
  loadTransfers: () => Promise<void>;
}

export function parentPath(side: Side, path: string): string {
  if (side === 'remote' || !/^[A-Za-z]:[\\/]/.test(path)) {
    const p = path.replace(/\/+$/, '');
    const i = p.lastIndexOf('/');
    return i <= 0 ? '/' : p.slice(0, i);
  }
  const p = path.replace(/[\\/]+$/, '');
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return i <= 2 ? p.slice(0, 3) : p.slice(0, i);
}

export const useFiles = create<FilesState>((set, get) => {
  const fail = (e: unknown) => {
    if (toIpcError(e).code === 'sftp.disconnected') set({ disconnected: true });
    toast.error(describeError(e));
  };
  const list = (side: Side, path: string) => {
    const b = get().browser;
    if (side === 'local') return api.localList(path);
    if (!b) throw new Error('SFTP не открыт');
    return api.sftpList(b.id, path);
  };
  const patch = (side: Side, p: Partial<PanelState>) =>
    set((s) => ({ [side]: { ...s[side], ...p } }) as Partial<FilesState>);

  return {
    browser: null,
    disconnected: false,
    local: emptyPanel(),
    remote: emptyPanel(),
    transfers: {},
    policy: 'ask',

    openFor: async (sessionId) => {
      const current = get().browser;
      if (current?.sessionId === sessionId && !get().disconnected) return;
      if (current) await get().closeBrowser();
      try {
        const browser = await api.sftpOpen(sessionId);
        set({ browser, disconnected: false, remote: emptyPanel() });
        await get().navigate('remote', browser.home);
      } catch (e) {
        fail(e);
      }
    },

    reopen: async () => {
      const b = get().browser;
      if (!b) return;
      try {
        const browser = await api.sftpReopen(b.id);
        set({ browser, disconnected: false });
        await get().refresh('remote');
      } catch (e) {
        fail(e);
      }
    },

    closeBrowser: async () => {
      const b = get().browser;
      set({ browser: null, remote: emptyPanel(), disconnected: false });
      if (b) await api.sftpClose(b.id).catch(() => {});
    },

    initLocal: async () => {
      if (get().local.path) return;
      try {
        await get().navigate('local', await api.localHome());
      } catch (e) {
        fail(e);
      }
    },

    navigate: async (side, path) => {
      patch(side, { loading: true, error: null });
      try {
        const entries = await list(side, path);
        patch(side, {
          path,
          entries,
          selected: [],
          cursor: entries[0]?.path ?? null,
          loading: false,
        });
      } catch (e) {
        if (toIpcError(e).code === 'sftp.disconnected') set({ disconnected: true });
        patch(side, { loading: false, error: describeError(e) });
      }
    },

    refresh: async (side) => {
      const { path, selected, cursor } = get()[side];
      if (!path) return;
      try {
        const entries = await list(side, path);
        const exists = new Set(entries.map((e) => e.path));
        patch(side, {
          entries,
          error: null,
          selected: selected.filter((p) => exists.has(p)),
          cursor: cursor && exists.has(cursor) ? cursor : (entries[0]?.path ?? null),
        });
      } catch (e) {
        if (toIpcError(e).code === 'sftp.disconnected') set({ disconnected: true });
        patch(side, { error: describeError(e) });
      }
    },

    select: (side, path, mode) => {
      const panel = get()[side];
      let selected: string[];
      if (mode === 'toggle') {
        selected = panel.selected.includes(path)
          ? panel.selected.filter((p) => p !== path)
          : [...panel.selected, path];
      } else if (mode === 'range' && panel.cursor) {
        const ids = panel.entries.map((e) => e.path);
        const [a, b] = [ids.indexOf(panel.cursor), ids.indexOf(path)].sort((x, y) => x - y);
        selected = ids.slice(a, (b ?? a ?? 0) + 1);
      } else {
        selected = [path];
      }
      patch(side, { selected, cursor: path });
    },

    setCursor: (side, path) => patch(side, { cursor: path }),

    mkdir: async (side, name) => {
      const { path } = get()[side];
      const b = get().browser;
      try {
        if (side === 'local') await api.localMkdir(path, name);
        else if (b) await api.sftpMkdir(b.id, path, name);
        await get().refresh(side);
      } catch (e) {
        fail(e);
      }
    },

    rename: async (side, path, name) => {
      const b = get().browser;
      try {
        if (side === 'local') await api.localRename(path, name);
        else if (b) await api.sftpRename(b.id, path, name);
        await get().refresh(side);
      } catch (e) {
        fail(e);
      }
    },

    remove: async (side, paths) => {
      const b = get().browser;
      for (const p of paths) {
        try {
          if (side === 'local') await api.localRemove(p);
          else if (b) await api.sftpRemove(b.id, p);
        } catch (e) {
          fail(e);
          break;
        }
      }
      await get().refresh(side);
    },

    chmod: async (side, path, mode) => {
      const b = get().browser;
      try {
        if (side === 'local') await api.localChmod(path, mode);
        else if (b) await api.sftpChmod(b.id, path, mode);
        await get().refresh(side);
      } catch (e) {
        fail(e);
      }
    },

    copy: async (from, paths) => {
      const b = get().browser;
      if (!b || paths.length === 0) return;
      const { policy } = get();
      try {
        const queued =
          from === 'local'
            ? await api.transferUpload(b.id, paths, get().remote.path, policy)
            : await api.transferDownload(b.id, paths, get().local.path, policy);
        queued.forEach((t) => get().applyTransfer(t));
        if (queued.length === 0) toast.info('Нечего передавать');
      } catch (e) {
        fail(e);
      }
    },

    uploadPaths: async (paths) => get().copy('local', paths),

    setPolicy: (policy) => set({ policy }),

    applyTransfer: (t) => {
      const prev = get().transfers[t.id];
      set((s) => ({ transfers: { ...s.transfers, [t.id]: t } }));
      onTransferChanged(prev, t);
      // A finished transfer changes the destination listing.
      if (t.state === 'done' && prev?.state !== 'done') {
        const side: Side = t.direction === 'upload' ? 'remote' : 'local';
        const dest = t.direction === 'upload' ? t.remotePath : t.localPath;
        if (parentPath(side, dest) === get()[side].path) void get().refresh(side);
      }
      if (t.errorCode === 'sftp.disconnected') set({ disconnected: true });
    },

    loadTransfers: async () => {
      const all = await api.transfersList();
      set({ transfers: Object.fromEntries(all.map((t) => [t.id, t])) });
    },
  };
});
