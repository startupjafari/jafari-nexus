import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from '@tauri-apps/plugin-notification';

import { useSettings } from '../stores/settings';

/**
 * System notifications (ADR-0018, «Уведомления: когда и что»): only while
 * the Jafari Terminal window is in the background, only with the setting on, never
 * more than one per subject a minute and a handful a minute overall. The app
 * itself always shows the same state (tab dot, banner, transfer list), so a
 * notice that is dropped loses nothing. What is announced, and the texts,
 * live in `notices.ts`.
 */

export interface Notice {
  /** What it is about (`session:<id>`): one notice per subject per cooldown. */
  subject: string;
  title: string;
  body?: string;
}

/** The same subject is not announced again within this time. */
export const SUBJECT_COOLDOWN_MS = 60_000;
/** At most RATE_LIMIT notices per RATE_WINDOW_MS, whatever they are about. */
export const RATE_LIMIT = 5;
export const RATE_WINDOW_MS = 60_000;
/** Batched items are sent once none has arrived for this long… */
export const BATCH_QUIET_MS = 3_000;
/** …or this long after the first one, whichever comes first. */
export const BATCH_MAX_MS = 30_000;

/** Window focus from Tauri events; null until the first one arrives. */
let focused: boolean | null = null;
let stopFocus: (() => void) | null = null;
/** Permission is asked once, at the first notice, never at startup. */
let permission: Promise<boolean> | null = null;
const lastBySubject = new Map<string, number>();
let sentAt: number[] = [];

interface Batch {
  items: Map<string, unknown>;
  first: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  render: (items: unknown[]) => Notice;
}
const batches = new Map<string, Batch>();

/**
 * Follows the window's focus through Tauri's focus/blur events (they need
 * only `core:event:default`; `isFocused()` would need another permission).
 * Until the first event, `document.hasFocus()` answers. Idempotent; called
 * lazily by the first notice if the app did not call it at startup. Returns
 * the stop function.
 */
export function startNotifications(): () => void {
  if (!stopFocus) {
    let unlisten: Promise<() => void>;
    try {
      unlisten = getCurrentWindow().onFocusChanged(({ payload }) => {
        focused = payload;
      });
    } catch {
      return () => {}; // not inside Tauri
    }
    unlisten.catch(() => {});
    stopFocus = () => {
      unlisten.then((f) => f()).catch(() => {});
    };
  }
  return () => {
    stopFocus?.();
    stopFocus = null;
    focused = null;
  };
}

/** Whether the user is looking at Jafari Terminal right now. */
export function isWindowFocused(): boolean {
  if (focused !== null) return focused;
  return typeof document === 'undefined' || document.hasFocus();
}

/**
 * Which window may notify. With several main windows only the primary one
 * sends, or every window would post the same notice; App installs the check
 * (app/windows.ts) to keep this module free of window imports.
 */
let senderGate: () => boolean = () => true;

/** Lets only the windows `gate` approves send notifications. */
export function setNotificationGate(gate: () => boolean): void {
  senderGate = gate;
}

/** The setting is on and the window is in the background. */
function wanted(): boolean {
  if (useSettings.getState().settings?.systemNotifications !== true) return false;
  if (!senderGate()) return false;
  if (!stopFocus) startNotifications();
  return !isWindowFocused();
}

/** Shows a notice if the window is in the background and the user allows it. */
export function notify(notice: Notice): void {
  if (!wanted()) return;
  const now = Date.now();
  for (const [subject, at] of lastBySubject) {
    if (now - at >= SUBJECT_COOLDOWN_MS) lastBySubject.delete(subject);
  }
  if (lastBySubject.has(notice.subject)) return;
  lastBySubject.set(notice.subject, now);
  deliver(notice, now);
}

/**
 * Collects items under `key` (an item with the same `id` is counted once)
 * and sends one notice for all of them: «Передачи завершены: 3».
 */
export function notifyBatched<T>(
  key: string,
  id: string,
  item: T,
  render: (items: T[]) => Notice,
): void {
  if (!wanted()) return;
  const now = Date.now();
  let batch = batches.get(key);
  if (!batch) {
    batch = { items: new Map(), first: now, timer: undefined, render: render as Batch['render'] };
    batches.set(key, batch);
  }
  batch.items.set(id, item);
  clearTimeout(batch.timer);
  const wait = Math.min(BATCH_QUIET_MS, batch.first + BATCH_MAX_MS - now);
  batch.timer = setTimeout(() => flush(key), Math.max(0, wait));
}

function flush(key: string) {
  const batch = batches.get(key);
  batches.delete(key);
  // Back at the window by now: the app shows it.
  if (!batch || batch.items.size === 0 || !wanted()) return;
  deliver(batch.render([...batch.items.values()]), Date.now());
}

function deliver(notice: Notice, now: number) {
  sentAt = sentAt.filter((t) => now - t < RATE_WINDOW_MS);
  if (sentAt.length >= RATE_LIMIT) return;
  sentAt.push(now);
  void permitted().then((ok) => {
    if (!ok || !wanted()) return;
    try {
      sendNotification(
        notice.body ? { title: notice.title, body: notice.body } : { title: notice.title },
      );
    } catch {
      // No notification service: the app shows the same state.
    }
  });
}

/**
 * Asks once. On desktop the plugin reports «granted» without a prompt (the
 * real switch is in the OS settings); a refusal is remembered until restart.
 */
function permitted(): Promise<boolean> {
  permission ??= (async () => {
    if (await isPermissionGranted()) return true;
    return (await requestPermission()) === 'granted';
  })().catch(() => false);
  return permission;
}

/** Clears focus, permission, cooldowns and pending batches. */
export function resetNotificationsForTesting() {
  stopFocus?.();
  stopFocus = null;
  focused = null;
  permission = null;
  lastBySubject.clear();
  sentAt = [];
  for (const b of batches.values()) clearTimeout(b.timer);
  batches.clear();
}
