import { describe, expect, it } from 'vitest';

import { IpcError, describeError, toIpcError } from './errors';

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
});
