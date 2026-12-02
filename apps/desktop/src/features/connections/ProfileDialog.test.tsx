import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useGroups } from '../../stores/groups';
import { useProfiles } from '../../stores/profiles';
import { choose } from '../../test/choose';
import { ProfileDialog } from './ProfileDialog';

function core(dialog: () => unknown) {
  const calls: { cmd: string; args: unknown }[] = [];
  mockIPC((cmd, args) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'local_home':
        return '/home/u';
      case 'plugin:dialog|open':
        return dialog();
      case 'profile_create':
        return { ...(args as { input: object }).input, id: 'p1' };
      case 'profiles_list':
        return [];
      default:
        throw new Error(`unexpected ${cmd}`);
    }
  });
  return calls;
}

async function keyForm() {
  render(<ProfileDialog open initial={null} onClose={vi.fn()} />);
  const user = userEvent.setup();
  const dialog = screen.getByRole('dialog', { name: 'Новый сервер' });
  await choose(user, within(dialog).getByLabelText('Аутентификация'), 'Файл ключа');
  return { user, dialog, input: within(dialog).getByLabelText('Путь к приватному ключу') };
}

describe('private key picker', () => {
  beforeEach(() => {
    useGroups.setState({ groups: [] });
    useProfiles.setState({ profiles: [], loaded: true });
  });

  it('opens the file dialog in ~/.ssh and saves the chosen path', async () => {
    const calls = core(() => '/home/u/.ssh/id_ed25519');
    const { user, dialog, input } = await keyForm();
    await user.click(within(dialog).getByRole('button', { name: 'Выбрать…' }));
    await waitFor(() => expect(input).toHaveValue('/home/u/.ssh/id_ed25519'));
    expect(calls.find((c) => c.cmd === 'plugin:dialog|open')?.args).toEqual({
      options: {
        title: 'Приватный ключ SSH',
        defaultPath: '/home/u/.ssh',
        multiple: false,
        directory: false,
      },
    });
    await user.type(within(dialog).getByLabelText('Хост'), 'web1.example.com');
    await user.type(within(dialog).getByLabelText('Пользователь'), 'deploy');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'profile_create')?.args).toMatchObject({
        input: { authMethod: 'key', keyPath: '/home/u/.ssh/id_ed25519' },
      }),
    );
  });

  it('a typed path is the starting point; cancel leaves it untouched', async () => {
    const calls = core(() => null);
    const { user, dialog, input } = await keyForm();
    await user.type(input, '/keys/deploy.pem');
    await user.click(within(dialog).getByRole('button', { name: 'Выбрать…' }));
    await waitFor(() => expect(calls.some((c) => c.cmd === 'plugin:dialog|open')).toBe(true));
    expect(calls.find((c) => c.cmd === 'plugin:dialog|open')?.args).toMatchObject({
      options: { defaultPath: '/keys/deploy.pem' },
    });
    expect(calls.some((c) => c.cmd === 'local_home')).toBe(false);
    expect(input).toHaveValue('/keys/deploy.pem');
  });

  it('shows a dialog failure under the key field', async () => {
    core(() => {
      throw 'dialog.open not allowed';
    });
    const { user, dialog } = await keyForm();
    await user.click(within(dialog).getByRole('button', { name: 'Выбрать…' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('not allowed');
  });
});

describe('validation before saving', () => {
  beforeEach(() => {
    useGroups.setState({ groups: [] });
    useProfiles.setState({ profiles: [], loaded: true });
  });

  it('a port outside 1–65535 is explained in Russian and nothing is sent', async () => {
    const calls = core(() => null);
    render(<ProfileDialog open initial={null} onClose={vi.fn()} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole('dialog', { name: 'Новый сервер' });
    await user.type(within(dialog).getByLabelText('Хост'), 'web1.example.com');
    await user.type(within(dialog).getByLabelText('Пользователь'), 'deploy');
    const port = within(dialog).getByLabelText('Порт');
    await user.clear(port);
    await user.type(port, '70000');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('от 1 до 65535');
    expect(calls.some((c) => c.cmd === 'profile_create')).toBe(false);
  });

  it('a key path under ~ is saved as a full path', async () => {
    const calls = core(() => null);
    const { user, dialog, input } = await keyForm();
    await user.type(input, '~/.ssh/id_ed25519');
    await user.type(within(dialog).getByLabelText('Хост'), 'web1.example.com');
    await user.type(within(dialog).getByLabelText('Пользователь'), 'deploy');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'profile_create')?.args).toMatchObject({
        input: { keyPath: '/home/u/.ssh/id_ed25519' },
      }),
    );
  });
});
