import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { useFiles } from '../../stores/files';
import { installFakeCore } from '../../test/fakeCore';
import { FilePanel } from './FilePanel';
import { TransferList } from './TransferList';

describe('file manager', () => {
  beforeEach(() =>
    useFiles.setState({
      browser: null,
      disconnected: false,
      transfers: {},
      policy: 'ask',
      local: { path: '', entries: [], selected: [], cursor: null, loading: false, error: null },
      remote: { path: '', entries: [], selected: [], cursor: null, loading: false, error: null },
    }),
  );

  it('navigates with the keyboard and uploads the cursor file with F5', async () => {
    const core = installFakeCore();
    await useFiles.getState().initLocal();
    await useFiles.getState().openFor('s1');
    render(<FilePanel side="local" title="Этот компьютер" />);
    const list = screen.getByRole('listbox', { name: 'Файлы: Этот компьютер' });
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(
      expect.arrayContaining([expect.stringContaining('docs'), expect.stringContaining('a.txt')]),
    );
    const user = userEvent.setup();
    list.focus();
    await user.keyboard('{ArrowDown}{F5}');
    await waitFor(() => expect(core.calls.some((c) => c.cmd === 'transfer_upload')).toBe(true));
    expect(core.calls.find((c) => c.cmd === 'transfer_upload')?.args).toEqual({
      browserId: 'b1',
      localPaths: ['/home/me/a.txt'],
      remoteDir: '/srv',
      policy: 'ask',
    });
    expect(Object.values(useFiles.getState().transfers)).toHaveLength(1);
  });

  it('shows conflict choices and sends the decision', async () => {
    const core = installFakeCore();
    useFiles.getState().applyTransfer({
      id: 't9',
      browserId: 'b1',
      direction: 'upload',
      localPath: '/home/me/a.txt',
      remotePath: '/srv/a.txt',
      size: 5,
      transferred: 0,
      state: 'conflict',
      policy: 'ask',
      error: null,
      errorCode: null,
      bytesPerSec: 0,
      attempts: 1,
    });
    render(<TransferList />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Обе' }));
    expect(core.calls.find((c) => c.cmd === 'transfer_resolve')?.args).toEqual({
      id: 't9',
      policy: 'rename',
    });
  });

  it('marks the browser disconnected when a transfer fails that way', () => {
    useFiles.getState().applyTransfer({
      id: 't1',
      browserId: 'b1',
      direction: 'download',
      localPath: '/x',
      remotePath: '/y',
      size: 1,
      transferred: 0,
      state: 'failed',
      policy: 'ask',
      error: 'lost',
      errorCode: 'sftp.disconnected',
      bytesPerSec: 0,
      attempts: 1,
    });
    expect(useFiles.getState().disconnected).toBe(true);
  });
});
