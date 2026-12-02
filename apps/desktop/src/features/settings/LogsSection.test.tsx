import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { describe, expect, it, vi } from 'vitest';

import { LogsSection } from './LogsSection';

const settings = { autoLog: false, stripAnsi: true, maxFileMib: 10, keepFiles: 5 };

function core(folder: string | null, pressed = 'Отмена') {
  const calls: { cmd: string; args: unknown }[] = [];
  mockIPC((cmd, args) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'session_logs':
        return [{ name: 'web1-20261201.log', size: 2048, modified: 1 }];
      case 'local_home':
        return '/home/u';
      case 'plugin:dialog|open':
        return folder;
      case 'plugin:dialog|message':
        return pressed;
      case 'session_log_delete':
        return null;
      case 'session_log_export':
        return '/mnt/share/web1-20261201.log';
      default:
        throw new Error(`unexpected ${cmd}`);
    }
  });
  return calls;
}

async function openExport() {
  render(<LogsSection value={settings} onChange={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Экспортировать web1-20261201.log' }));
  const dialog = await screen.findByRole('dialog', { name: 'Экспорт лога' });
  const input = within(dialog).getByLabelText(/Папка назначения/);
  await waitFor(() => expect(input).toHaveValue('/home/u'));
  return { user, dialog, input };
}

describe('session log export', () => {
  it('chooses the destination folder with the native dialog', async () => {
    const calls = core('/mnt/share');
    const { user, dialog, input } = await openExport();
    await user.click(within(dialog).getByRole('button', { name: 'Выбрать…' }));
    await waitFor(() => expect(input).toHaveValue('/mnt/share'));
    expect(calls.find((c) => c.cmd === 'plugin:dialog|open')?.args).toEqual({
      options: {
        title: 'Папка для копии лога',
        defaultPath: '/home/u',
        multiple: false,
        directory: true,
        canCreateDirectories: true,
      },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить копию' }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'session_log_export')?.args).toEqual({
        name: 'web1-20261201.log',
        destDir: '/mnt/share',
      }),
    );
  });

  it('cancelling the dialog keeps the typed folder', async () => {
    const calls = core(null);
    const { user, dialog, input } = await openExport();
    await user.clear(input);
    await user.type(input, '/srv/logs');
    await user.click(within(dialog).getByRole('button', { name: 'Выбрать…' }));
    await waitFor(() => expect(calls.some((c) => c.cmd === 'plugin:dialog|open')).toBe(true));
    expect(input).toHaveValue('/srv/logs');
  });
});

describe('session log delete', () => {
  it.each([
    ['Отмена', false],
    ['Удалить', true],
  ])('asks with a native alert first; «%s» deletes: %s', async (pressed, deleted) => {
    const calls = core(null, pressed);
    render(<LogsSection value={settings} onChange={vi.fn()} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Удалить web1-20261201.log' }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'plugin:dialog|message')?.args).toMatchObject({
        title: 'Удалить лог «web1-20261201.log»?',
        kind: 'warning',
      }),
    );
    await waitFor(() =>
      expect(calls.filter((c) => c.cmd === 'session_logs')).toHaveLength(deleted ? 2 : 1),
    );
    expect(calls.find((c) => c.cmd === 'session_log_delete')?.args).toEqual(
      deleted ? { name: 'web1-20261201.log' } : undefined,
    );
  });
});
