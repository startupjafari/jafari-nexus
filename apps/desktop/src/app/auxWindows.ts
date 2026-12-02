import { listen } from '@tauri-apps/api/event';

import { call } from '../ipc/api';
import { currentTheme } from './theme';

/**
 * Settings and Diagnostics live in their own windows (Apple HIG «Settings»:
 * ⌘, opens a separate window; GNOME's Preferences window; Windows' settings
 * as a separate window rather than a page among the work). One bundle serves
 * every window: `main.tsx` picks the root by the window label, which equals
 * the kind here. The core creates the window (`app_open_window`) so it gets
 * the main window's WebView data directory (Portable Mode, T23) and its own
 * capability (`capabilities/<label>.json`, ADR-0001).
 */
export type AuxWindowKind = 'settings' | 'diagnostics';

/** Which root a window shows, by its label; anything unknown is the main window. */
export type WindowRole = 'main' | AuxWindowKind;

export function windowRole(label: string): WindowRole {
  return label === 'settings' || label === 'diagnostics' ? label : 'main';
}

/** Must match `AUX_PANE_EVENT` in src-tauri/src/window.rs. */
export const AUX_PANE_EVENT = 'jafari-terminal://aux-pane';
/** Must match `AUX_PANE_GLOBAL` in src-tauri/src/window.rs. */
const AUX_PANE_GLOBAL = '__JAFARI_TERMINAL_AUX_PANE__';

/**
 * Brings the window forward, opening it if needed; `pane` is the Settings
 * pane to show (`hotkeys`…). Rejects with an `IpcError` if the window cannot
 * be made.
 */
export async function openAuxWindow(kind: AuxWindowKind, pane?: string): Promise<void> {
  await call<null>('app_open_window', {
    kind,
    pane: pane ?? null,
    // The new window paints this background until its page has the theme.
    dark: currentTheme() === 'dark',
  });
}

/**
 * In an auxiliary window: the pane asked for when it was created (the core
 * sets it before the page runs), or null.
 */
export function requestedPane(): string | null {
  const pane = (window as unknown as Record<string, unknown>)[AUX_PANE_GLOBAL];
  return typeof pane === 'string' ? pane : null;
}

/** In an auxiliary window: panes asked for while it is open. Returns the stop function. */
export function onPaneRequest(handler: (pane: string) => void): () => void {
  const stop = listen<string>(AUX_PANE_EVENT, (e) => {
    if (typeof e.payload === 'string') handler(e.payload);
  });
  return () => {
    stop.then((f) => f()).catch(() => {});
  };
}
