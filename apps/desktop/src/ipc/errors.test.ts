import { describe, expect, it } from 'vitest';

import { IpcError, describeError, scrubTauriMessage, toIpcError } from './errors';

describe('toIpcError', () => {
  it('keeps the code and details of a core payload', () => {
    const e = toIpcError({
      code: 'validation.invalid',
      message: 'bad',
      details: { field: 'color' },
    });
    expect(e).toBeInstanceOf(IpcError);
    expect(e.code).toBe('validation.invalid');
    expect(e.details).toEqual({ field: 'color' });
  });

  it('wraps plain Tauri rejections', () => {
    const e = toIpcError('command app_info not allowed');
    expect(e.code).toBe('ipc.failure');
    expect(e.message).toContain('not allowed');
  });

  it('describes storage failures without internals', () => {
    expect(describeError({ code: 'storage.failure', message: 'disk I/O at /x' })).not.toContain(
      '/x',
    );
  });

  it('drops quoted argument values from Tauri messages and bounds the length', () => {
    const raw =
      'invalid args `credentials` for command `session_open_ssh`: invalid type: string "Hunter2-secret", expected struct';
    const e = toIpcError(raw);
    expect(e.code).toBe('ipc.failure');
    expect(e.message).not.toContain('Hunter2-secret');
    expect(e.message).toContain('invalid type: string "…"');
    expect(scrubTauriMessage(`x "${'A'.repeat(5000)}"`).length).toBeLessThan(310);
    expect(scrubTauriMessage('B'.repeat(5000)).length).toBeLessThanOrEqual(301);
  });
});
