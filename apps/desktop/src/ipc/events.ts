import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { CoreEvent } from '@jafari-terminal/shared-types';

/** Must match `CORE_EVENT` in src-tauri/src/lib.rs. */
export const CORE_EVENT = 'jafari-terminal://core-event';

export function onCoreEvent(handler: (event: CoreEvent) => void): Promise<UnlistenFn> {
  return listen<CoreEvent>(CORE_EVENT, (e) => handler(e.payload));
}
