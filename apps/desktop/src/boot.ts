// Imported first by main.tsx: installs error reporting before any other
// module runs, so even a failure while loading the app reaches the log.
import { invoke } from '@tauri-apps/api/core';

export function reportToCore(level: 'error' | 'warn' | 'info', message: string) {
  invoke('ui_log', { level, message: message.slice(0, 4000) }).catch(() => {});
}

window.addEventListener('error', (e) => {
  reportToCore('error', `${e.message} (${e.filename}:${e.lineno}:${e.colno})`);
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason as { stack?: string; message?: string } | undefined;
  reportToCore('error', `unhandled rejection: ${r?.stack ?? r?.message ?? String(e.reason)}`);
});

// The WebView's own context menu (Back/Reload/Inspect…) is a browser leftover in a
// desktop app. It stays only where it offers text editing: editable fields and text
// marked `data-selectable`. App menus call preventDefault themselves, so they don't
// depend on this guard.
const EDITABLE_TEXT = [
  // Non-text inputs (checkbox, range, buttons…) have nothing to cut or paste.
  'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image])',
  // xterm's hidden helper textarea sits under the cursor after a right click; its
  // native Paste would skip the terminal's paste confirmation.
  'textarea:not(.xterm-helper-textarea)',
  '[contenteditable]:not([contenteditable=false])',
].join(',');

/**
 * Whether a right click on `target` keeps the WebView's native menu: inside editable text
 * always (Cut/Copy/Paste), inside `[data-selectable]` only while text is selected — with
 * nothing selected the native menu there is just Back/Reload.
 */
export function keepsNativeContextMenu(target: EventTarget | null, selection: string): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(EDITABLE_TEXT)) return true;
  return selection.length > 0 && target.closest('[data-selectable]') !== null;
}

/** Installs the document-level guard; returns its removal (for tests). */
export function installContextMenuGuard(doc: Document = document): () => void {
  const onContextMenu = (e: MouseEvent): void => {
    if (!keepsNativeContextMenu(e.target, doc.getSelection()?.toString() ?? '')) {
      e.preventDefault();
    }
  };
  doc.addEventListener('contextmenu', onContextMenu);
  return () => doc.removeEventListener('contextmenu', onContextMenu);
}

installContextMenuGuard();
