import type {
  Direction,
  ErrorPayload,
  SessionInfo,
  TransferInfo,
  TunnelStatus,
} from '@jafari-terminal/shared-types';

import { describeError } from '../ipc/errors';
import { notify, notifyBatched, type Notice } from './notify';

/**
 * What Jafari Terminal announces with a system notification, and the words
 * (ADR-0018, «Уведомления: когда и что»). Only things that stopped on their
 * own and will not recover without the user, plus long transfers finishing.
 * `notify.ts` decides whether a notice is shown at all.
 */

/** A finished transfer is announced when this much time passed since it was queued. */
export const LONG_TRANSFER_MS = 10_000;

const NAME_MAX = 60;
const BODY_MAX = 200;
const SESSION_HINT = 'Переподключиться можно в панели сессии.';
const TUNNEL_HINT = 'Подробности — в разделе «Туннели».';
const TRANSFER_HINT = 'Подробности — в списке передач.';

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * The UI text for an error. A code without its own text falls back to
 * `fallback`: the raw core message may name hosts, users or paths, and
 * notifications are shown on the lock screen.
 */
export function noticeError(error: ErrorPayload | null | undefined, fallback: string): string {
  if (!error) return fallback;
  const text = describeError(error);
  return quotesCore(text, error.message) ? fallback : clip(text, BODY_MAX);
}

/**
 * Whether the UI text repeats the core message or its detail part: texts such as
 * «Нет прав: <путь>» quote what follows the core's «permission denied: ».
 */
function quotesCore(text: string, message: string): boolean {
  if (!message) return false;
  if (text.includes(message)) return true;
  const detail = message.slice(message.indexOf(': ') + 2);
  return message.includes(': ') && detail.trim().length >= 3 && text.includes(detail);
}

/**
 * An SSH session that was up and is now down for good: dropped without
 * auto-reconnect (connected → error), automatic reconnect gave up
 * (reconnecting → error), or the shell on the server was killed or failed.
 * A clean `exit` (code 0) is the user's own doing and is not announced.
 */
export function sessionNotice(prev: SessionInfo, next: SessionInfo): Notice | null {
  if (next.kind.type !== 'ssh' || prev.state === next.state) return null;
  const name = clip(next.kind.profileName || next.title, NAME_MAX);
  const subject = `session:${next.id}`;
  if (next.state === 'error' && (prev.state === 'connected' || prev.state === 'reconnecting')) {
    return {
      subject,
      title: `Соединение потеряно: ${name}`,
      // «Соединение потеряно.» again would only repeat the title.
      body:
        next.error?.code === 'ssh.disconnected'
          ? SESSION_HINT
          : noticeError(next.error, SESSION_HINT),
    };
  }
  const exit = next.exit;
  if (
    next.state === 'disconnected' &&
    prev.state === 'connected' &&
    exit &&
    (exit.signal || exit.code !== 0)
  ) {
    return {
      subject,
      title: `Сессия завершена: ${name}`,
      body: exit.signal
        ? `Оболочку на сервере остановил сигнал ${clip(exit.signal, 16)}.`
        : `Оболочка на сервере завершилась с кодом ${exit.code}.`,
    };
  }
  return null;
}

/** A tunnel that went into the error state: it failed or gave up reconnecting. */
export function tunnelNotice(
  prev: TunnelStatus | undefined,
  next: TunnelStatus,
  name: string | undefined,
): Notice | null {
  if (next.state !== 'error' || prev?.state === 'error') return null;
  return {
    subject: `tunnel:${next.id}`,
    title: name?.trim() ? `Туннель остановлен: ${clip(name, NAME_MAX)}` : 'Туннель остановлен',
    body: noticeError(next.error, TUNNEL_HINT),
  };
}

/** File name a transfer is shown by (the source side). */
export function transferName(t: Pick<TransferInfo, 'direction' | 'localPath' | 'remotePath'>) {
  return (t.direction === 'upload' ? t.localPath : t.remotePath).split(/[\\/]/).pop() ?? '';
}

export interface TransferEnd {
  name: string;
  direction: Direction;
  error: ErrorPayload | null;
}

function names(items: TransferEnd[]): string {
  const shown = items
    .slice(0, 3)
    .map((t) => t.name)
    .join(', ');
  return items.length > 3 ? `${shown} и ещё ${items.length - 3}` : shown;
}

export function transfersDoneNotice(items: TransferEnd[]): Notice {
  const [one] = items;
  if (items.length === 1 && one) {
    return {
      subject: 'transfers:done',
      title: `Передача завершена: ${one.name}`,
      body: one.direction === 'upload' ? 'Файл загружен на сервер.' : 'Файл скачан на компьютер.',
    };
  }
  return {
    subject: 'transfers:done',
    title: `Передачи завершены: ${items.length}`,
    body: names(items),
  };
}

export function transfersFailedNotice(items: TransferEnd[]): Notice {
  const [one] = items;
  if (items.length === 1 && one) {
    return {
      subject: 'transfers:failed',
      title: `Передача не удалась: ${one.name}`,
      body: noticeError(one.error, TRANSFER_HINT),
    };
  }
  const codes = new Set(items.map((t) => t.error?.code));
  return {
    subject: 'transfers:failed',
    title: `Передачи не удались: ${items.length}`,
    // One cause for all (usually a lost connection) says more than names.
    body: codes.size === 1 && one ? noticeError(one.error, names(items)) : names(items),
  };
}

// --- Store hooks -----------------------------------------------------------

export function onSessionChanged(prev: SessionInfo, next: SessionInfo) {
  const notice = sessionNotice(prev, next);
  if (notice) notify(notice);
}

export function onTunnelChanged(
  prev: TunnelStatus | undefined,
  next: TunnelStatus,
  name: string | undefined,
) {
  const notice = tunnelNotice(prev, next, name);
  if (notice) notify(notice);
}

/** When this UI first saw each unfinished transfer (queued or later). */
const queuedAt = new Map<string, number>();

/**
 * Follows a transfer: a finished one is announced if it took at least
 * LONG_TRANSFER_MS since it was queued (queue time counts — that is what
 * the user waited); a failed one always. Ends this close together are
 * announced together. Cancelled and skipped ones are the user's choice.
 */
export function onTransferChanged(
  prev: TransferInfo | undefined,
  t: TransferInfo,
  now = Date.now(),
) {
  if (t.state === 'queued' || t.state === 'running' || t.state === 'conflict') {
    if (!queuedAt.has(t.id)) queuedAt.set(t.id, now);
    return;
  }
  const since = queuedAt.get(t.id);
  queuedAt.delete(t.id);
  // Only transfers this window watched run, and each end once.
  if (since === undefined || prev?.state === t.state) return;
  const end: TransferEnd = {
    name: clip(transferName(t), NAME_MAX),
    direction: t.direction,
    error: t.errorCode ? { code: t.errorCode, message: t.error ?? '' } : null,
  };
  if (t.state === 'done' && now - since >= LONG_TRANSFER_MS) {
    notifyBatched('transfers:done', t.id, end, transfersDoneNotice);
  } else if (t.state === 'failed') {
    notifyBatched('transfers:failed', t.id, end, transfersFailedNotice);
  }
}

export function resetTransferWatchForTesting() {
  queuedAt.clear();
}
