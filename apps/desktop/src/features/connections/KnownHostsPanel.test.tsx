import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { beforeEach, describe, expect, it } from 'vitest';

import { useProfiles } from '../../stores/profiles';
import { useToasts } from '../../stores/toasts';
import { KnownHostsPanel } from './KnownHostsPanel';

function core(dialog: () => unknown, hosts: unknown[] = [], pressed = 'Отмена') {
  const calls: { cmd: string; args: unknown }[] = [];
  mockIPC((cmd, args) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'known_hosts_list':
        return hosts;
      case 'plugin:dialog|message':
        return pressed;
      case 'known_host_delete':
        return null;
      case 'local_home':
        return '/home/u';
      case 'plugin:dialog|open':
        return dialog();
      case 'known_hosts_import':
        return {
          path: (args as { path: string }).path,
          added: 2,
          alreadyKnown: 0,
          stats: {
            entries: 2,
            skippedHashed: 0,
            skippedPatterns: 0,
            skippedMarkers: 0,
            invalid: 0,
          },
        };
      default:
        throw new Error(`unexpected ${cmd}`);
    }
  });
  return calls;
}

describe('known_hosts import', () => {
  beforeEach(() => {
    useProfiles.setState({ knownHosts: [] });
    useToasts.setState({ toasts: [] });
  });

  it('«Выбрать…» opens the file dialog at ~/.ssh/known_hosts; importing stays explicit', async () => {
    const calls = core(() => '/backup/old_known_hosts');
    render(<KnownHostsPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Выбрать…' }));
    const input = screen.getByLabelText('Путь к known_hosts');
    await waitFor(() => expect(input).toHaveValue('/backup/old_known_hosts'));
    expect(calls.find((c) => c.cmd === 'plugin:dialog|open')?.args).toEqual({
      options: {
        title: 'Файл known_hosts для импорта',
        defaultPath: '/home/u/.ssh/known_hosts',
        multiple: false,
        directory: false,
      },
    });
    // Picking a file does not trust any key by itself.
    expect(calls.some((c) => c.cmd === 'known_hosts_import')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Импортировать' }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'known_hosts_import')?.args).toEqual({
        path: '/backup/old_known_hosts',
      }),
    );
  });

  it('starts from the typed path and reports a dialog failure', async () => {
    const calls = core(() => {
      throw 'dialog.open not allowed';
    });
    render(<KnownHostsPanel />);
    const user = userEvent.setup();
    const input = screen.getByLabelText('Путь к known_hosts');
    await user.type(input, '/etc/ssh/ssh_known_hosts');
    await user.click(screen.getByRole('button', { name: 'Выбрать…' }));
    await waitFor(() => expect(useToasts.getState().toasts.map((t) => t.kind)).toContain('error'));
    expect(calls.find((c) => c.cmd === 'plugin:dialog|open')?.args).toMatchObject({
      options: { defaultPath: '/etc/ssh/ssh_known_hosts' },
    });
    expect(calls.some((c) => c.cmd === 'local_home')).toBe(false);
    expect(input).toHaveValue('/etc/ssh/ssh_known_hosts');
  });
});

describe('known host delete', () => {
  const key = {
    id: 'k1',
    host: 'web',
    port: 2222,
    algorithm: 'ssh-ed25519',
    publicKey: '',
    fingerprint: 'SHA256:abc',
    source: 'confirmed',
    comment: '',
    addedAt: 0,
    lastSeenAt: null,
  };

  it.each([
    ['Отмена', false],
    ['Удалить', true],
  ])('asks with a native alert first; «%s» deletes: %s', async (pressed, deleted) => {
    const calls = core(() => null, [key], pressed);
    render(<KnownHostsPanel />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Удалить ключ web' }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'plugin:dialog|message')?.args).toMatchObject({
        title: 'Удалить ключ web:2222?',
        kind: 'warning',
      }),
    );
    if (deleted)
      await waitFor(() =>
        expect(calls.find((c) => c.cmd === 'known_host_delete')?.args).toEqual({ id: 'k1' }),
      );
    else expect(calls.some((c) => c.cmd === 'known_host_delete')).toBe(false);
  });
});
