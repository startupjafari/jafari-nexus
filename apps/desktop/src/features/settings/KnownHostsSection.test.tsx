import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProfiles } from '../../stores/profiles';
import { useToasts } from '../../stores/toasts';
import { chooseMenuItem, menuLabels, resetMenus } from '../../test/nativeMenu';
import { KnownHostsSection } from './KnownHostsSection';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));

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
    render(<KnownHostsSection />);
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
    render(<KnownHostsSection />);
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
    render(<KnownHostsSection />);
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

describe('known hosts table', () => {
  const host = (id: string, name: string, port = 22) => ({
    id,
    host: name,
    port,
    algorithm: 'ssh-ed25519',
    publicKey: '',
    fingerprint: `SHA256:${id}`,
    source: 'confirmed',
    comment: '',
    addedAt: 0,
    lastSeenAt: null,
  });

  beforeEach(() => {
    localStorage.clear();
    resetMenus();
  });

  it('sorted by host; Delete removes the selection after one confirmation', async () => {
    const calls = core(
      () => null,
      [host('k1', 'web'), host('k2', 'db'), host('k3', 'api', 2222)],
      'Удалить',
    );
    render(<KnownHostsSection />);
    const grid = await screen.findByRole('grid', { name: 'Доверенные ключи' });
    const rows = () => within(grid).getAllByRole('row').slice(1);
    expect(rows().map((r) => r.dataset.rowId)).toEqual(['k3', 'k2', 'k1']);

    fireEvent.mouseDown(rows()[0]!, { button: 0 });
    fireEvent.click(rows()[0]!, { button: 0 });
    fireEvent.click(rows()[1]!, { button: 0, shiftKey: true });
    fireEvent.contextMenu(rows()[1]!);
    await waitFor(() => expect(menuLabels()).toEqual(['Удалить ключи (2)']));

    fireEvent.keyDown(grid, { key: 'Delete' });
    await waitFor(() =>
      expect(calls.filter((c) => c.cmd === 'known_host_delete').map((c) => c.args)).toEqual([
        { id: 'k3' },
        { id: 'k2' },
      ]),
    );
    expect(calls.filter((c) => c.cmd === 'plugin:dialog|message')).toHaveLength(1);
    expect(calls.find((c) => c.cmd === 'plugin:dialog|message')?.args).toMatchObject({
      title: 'Удалить ключи (2)?',
    });
  });

  it('one key: copy its fingerprint or host from the menu', async () => {
    core(() => null, [host('k1', 'web', 2222)]);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<KnownHostsSection />);
    const grid = await screen.findByRole('grid', { name: 'Доверенные ключи' });
    fireEvent.contextMenu(within(grid).getAllByRole('row')[1]!);
    await waitFor(() =>
      expect(menuLabels()).toEqual([
        'Копировать отпечаток',
        'Копировать хост',
        '---',
        'Удалить ключ',
      ]),
    );
    chooseMenuItem('Копировать хост');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('web:2222'));
  });
});
