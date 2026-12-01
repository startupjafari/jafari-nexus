import type { TransferInfo } from '@jafari-nexus/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetTransferWatchForTesting } from '../app/notices';
import { notifyBatched } from '../app/notify';
import { useFiles } from './files';

vi.mock('../app/notify', () => ({ notify: vi.fn(), notifyBatched: vi.fn() }));

const transfer = (
  state: TransferInfo['state'],
  more: Partial<TransferInfo> = {},
): TransferInfo => ({
  id: 'x1',
  browserId: 'b1',
  direction: 'download',
  localPath: '/home/me/dump.sql',
  remotePath: '/srv/dump.sql',
  size: 10,
  transferred: 0,
  state,
  policy: 'ask',
  error: null,
  errorCode: null,
  bytesPerSec: 0,
  attempts: 1,
  ...more,
});

describe('transfer updates', () => {
  const batched = vi.mocked(notifyBatched);
  beforeEach(() => {
    vi.useFakeTimers();
    resetTransferWatchForTesting();
    batched.mockReset();
    useFiles.setState({ transfers: {} });
  });
  afterEach(() => vi.useRealTimers());

  it('a long transfer that finished is announced once', () => {
    const { applyTransfer } = useFiles.getState();
    applyTransfer(transfer('queued'));
    applyTransfer(transfer('running'));
    vi.advanceTimersByTime(12_000);
    applyTransfer(transfer('done'));
    applyTransfer(transfer('done'));
    expect(useFiles.getState().transfers.x1?.state).toBe('done');
    expect(batched).toHaveBeenCalledTimes(1);
    expect(batched.mock.calls[0]?.slice(0, 3)).toEqual([
      'transfers:done',
      'x1',
      { name: 'dump.sql', direction: 'download', error: null },
    ]);
  });

  it('a failure is announced even when it was quick', () => {
    const { applyTransfer } = useFiles.getState();
    applyTransfer(transfer('queued'));
    applyTransfer(transfer('failed', { errorCode: 'sftp.permission_denied', error: 'denied' }));
    expect(batched.mock.calls[0]?.[0]).toBe('transfers:failed');
  });
});
