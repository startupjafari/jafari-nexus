import { getCurrentWindow } from '@tauri-apps/api/window';

import { tabTitle } from '../features/workspace/titles';
import { useLayout } from '../stores/layout';
import { useProfiles } from '../stores/profiles';
import { useSessions } from '../stores/sessions';
import { OS, type Os } from './platform';

export const APP_NAME = 'Jafari Terminal';

/**
 * OS window title for the active tab. macOS shows the document alone (the
 * app name is in the menu bar); Windows and Linux follow «document — app».
 * Without a tab it is just the app.
 */
export function windowTitle(tab: string | null, os: Os = OS): string {
  const name = tab?.trim();
  if (!name) return APP_NAME;
  return os === 'macos' ? name : `${name} — ${APP_NAME}`;
}

/** Title of the active tab exactly as the TabBar shows it; null without tabs. */
export function activeTabTitle(): string | null {
  const { layout } = useLayout.getState();
  const tab = layout.tabs.find((t) => t.id === layout.activeTab);
  return tab ? tabTitle(layout, tab) : null;
}

/**
 * Keeps the OS window title on the active tab: its custom name, the shell's
 * own title (OSC 0/2, sanitised) or the profile name — whatever the TabBar
 * shows. Returns the stop function.
 */
export function startWindowTitle(
  setTitle: (title: string) => Promise<void> = async (title) => getCurrentWindow().setTitle(title),
): () => void {
  // Unknown at start (a reloaded WebView keeps the old title): always set once.
  let shown: string | null = null;
  const sync = () => {
    const title = windowTitle(activeTabTitle());
    if (title === shown) return;
    shown = title;
    setTitle(title).catch(() => {
      shown = null; // try again on the next change
    });
  };
  sync();
  const stops = [
    useLayout.subscribe(sync),
    useSessions.subscribe(sync),
    // A profile rename changes SSH tab titles.
    useProfiles.subscribe(sync),
  ];
  return () => stops.forEach((stop) => stop());
}
