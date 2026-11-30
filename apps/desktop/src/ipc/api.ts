import { Channel, invoke } from '@tauri-apps/api/core';
import type {
  AppInfo,
  BenchReport,
  BenchRequest,
  CloseReport,
  CommandName,
  ConnectionGroup,
  GroupInput,
  SessionInfo,
  Settings,
  ShellSpec,
} from '@jafari-nexus/shared-types';

import { toIpcError } from './errors';

/** The only place that calls `invoke`: command names are checked against the Rust list. */
export async function call<T>(cmd: CommandName, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw toIpcError(e);
  }
}

function channel(onFrame: (frame: ArrayBuffer) => void): Channel<ArrayBuffer> {
  const ch = new Channel<ArrayBuffer>();
  ch.onmessage = onFrame;
  return ch;
}

export const api = {
  appInfo: () => call<AppInfo>('app_info'),

  settingsGet: () => call<Settings>('settings_get'),
  settingsSave: (settings: Settings) => call<Settings>('settings_save', { settings }),

  groupsList: () => call<ConnectionGroup[]>('groups_list'),
  groupCreate: (input: GroupInput) => call<ConnectionGroup>('group_create', { input }),
  groupUpdate: (id: string, input: GroupInput) =>
    call<ConnectionGroup>('group_update', { id, input }),
  groupDelete: (id: string) => call<void>('group_delete', { id }),
  groupsReorder: (ids: string[]) => call<ConnectionGroup[]>('groups_reorder', { ids }),

  ipcPing: (seq: number) => call<number>('ipc_ping', { seq }),
  streamAck: (streamId: string, bytes: number) => call<boolean>('stream_ack', { streamId, bytes }),

  shellsList: () => call<ShellSpec[]>('shells_list'),
  sessionsList: () => call<SessionInfo[]>('sessions_list'),
  /** Opens a local shell; output arrives as binary frames on `onOutput`. */
  sessionOpenLocal: (
    shellId: string | null,
    cols: number,
    rows: number,
    onOutput: (frame: ArrayBuffer) => void,
  ) =>
    call<SessionInfo>('session_open_local', { shellId, cols, rows, onOutput: channel(onOutput) }),
  sessionAttach: (id: string, onOutput: (frame: ArrayBuffer) => void) =>
    call<void>('session_attach', { id, onOutput: channel(onOutput) }),
  sessionWrite: (id: string, data: string, binary = false) =>
    call<void>('session_write', { id, data, binary }),
  sessionResize: (id: string, cols: number, rows: number) =>
    call<void>('session_resize', { id, cols, rows }),
  sessionClose: (id: string) => call<CloseReport>('session_close', { id }),

  /** Streams binary frames to `onFrame`; each frame is acknowledged after processing. */
  ipcBenchmark: (
    request: BenchRequest,
    streamId: string,
    onFrame: (frame: ArrayBuffer) => void,
  ): Promise<BenchReport> => {
    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = onFrame;
    return call<BenchReport>('ipc_benchmark', { request, streamId, onFrame: channel });
  },
};
