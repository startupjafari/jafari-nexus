import type { ErrorPayload } from '@jafari-nexus/shared-types';

/** Error returned by a Nexus command; `code` is the stable contract (ADR-0007). */
export class IpcError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(payload: ErrorPayload) {
    super(payload.message);
    this.name = 'IpcError';
    this.code = payload.code;
    this.details = payload.details;
  }
}

function isPayload(value: unknown): value is ErrorPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ErrorPayload).code === 'string' &&
    typeof (value as ErrorPayload).message === 'string'
  );
}

/** Normalises anything thrown by `invoke` into an IpcError. */
export function toIpcError(raw: unknown): IpcError {
  if (raw instanceof IpcError) return raw;
  if (isPayload(raw)) return new IpcError(raw);
  // Tauri itself rejects with a plain string (e.g. missing permission).
  const message = raw instanceof Error ? raw.message : String(raw);
  return new IpcError({ code: 'ipc.failure', message });
}

/** Human text for an error, in the UI language. */
export function describeError(e: unknown): string {
  const err = toIpcError(e);
  switch (err.code) {
    case 'conflict':
      return err.message;
    case 'not_found':
      return 'Объект не найден — возможно, он уже удалён.';
    case 'validation.invalid':
      return `Некорректные данные: ${err.message}`;
    case 'storage.failure':
      return 'Ошибка базы данных. Подробности — в журнале приложения.';
    default:
      return err.message;
  }
}
