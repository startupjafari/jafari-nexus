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
