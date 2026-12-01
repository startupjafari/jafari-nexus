import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snippet } from '@jafari-nexus/shared-types';

import { setConfirmHandlerForTesting } from '../../app/confirm';
import { chooseMenuItem, menuLabels, resetMenus } from '../../test/nativeMenu';
import { EMPTY } from '../workspace/layout';
import { useLayout } from '../../stores/layout';
import { useSessions } from '../../stores/sessions';
import { useSnippets } from '../../stores/snippets';
import { installFakeCore } from '../../test/fakeCore';
import { SnippetRunDialog } from './SnippetRunDialog';
import { SnippetsView } from './SnippetsView';
import { startSnippet } from './run';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));

const snippet = (command: string, name = 's'): Snippet => ({
  id: `id-${name}`,
  name,
  description: '',
  command,
  category: 'ops',
  tags: ['disk'],
  favorite: false,
  createdAt: 1,
  updatedAt: 1,
});

const writes = (core: ReturnType<typeof installFakeCore>) =>
  core.calls
    .filter((c) => c.cmd === 'session_write')
    .map((c) => (c.args as { data: string }).data)
    .join('');

describe('snippets', () => {
  beforeEach(() => {
    useLayout.setState({ layout: EMPTY, starting: {}, restored: false });
    useSessions.setState({ sessions: {}, remoteTitles: {} });
    useSnippets.setState({ snippets: [], loaded: false });
  });

  it('creates a snippet through the form (tags split, validation shown)', async () => {
    const core = installFakeCore();
    render(<SnippetsView />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Сниппет' }));
    const dialog = screen.getByRole('dialog', { name: 'Новый сниппет' });
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Название'), 'Логи');
    await user.type(
      within(dialog).getByLabelText('Команда'),
      'journalctl -u {{{{unit}} -n {{{{lines:100}}',
    );
    expect(dialog).toHaveTextContent('Переменные: unit, lines');
    await user.type(within(dialog).getByLabelText('Теги (через пробел)'), 'logs systemd');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    const input = core.calls.find(
      (c) =>
        c.cmd === 'snippet_create' && (c.args as { input: { name: string } }).input.name === 'Логи',
    );
    expect((input?.args as { input: { tags: string[]; command: string } }).input).toMatchObject({
      tags: ['logs', 'systemd'],
      command: 'journalctl -u {{unit}} -n {{lines:100}}',
    });
  });

  it('filters by search text and #tag', async () => {
    const core = installFakeCore();
    core.setSnippets([
      snippet('df -h', 'Диск') as never,
      { ...snippet('uptime', 'Аптайм'), tags: [] } as never,
    ]);
    render(<SnippetsView />);
    const user = userEvent.setup();
    await screen.findByRole('listitem', { name: 'Диск' });
    await user.type(screen.getByLabelText('Поиск сниппетов'), '#disk');
    expect(screen.queryByRole('listitem', { name: 'Аптайм' })).toBeNull();
    expect(screen.getByRole('listitem', { name: 'Диск' })).toBeInTheDocument();
  });

  it('fills variables and executes in the active terminal', async () => {
    const core = installFakeCore();
    await useLayout.getState().newTab({ type: 'local', shellId: null });
    render(<SnippetRunDialog />);
    startSnippet(snippet('tail -n {{lines:50}} {{file}}'), true);
    const dialog = await screen.findByRole('dialog', { name: 'Сниппет «s»' });
    const user = userEvent.setup();
    expect(within(dialog).getByLabelText('lines')).toHaveValue('50');
    await user.type(within(dialog).getByLabelText('file'), '/var/log/syslog');
    await user.click(within(dialog).getByRole('button', { name: 'Выполнить' }));
    await waitFor(() => expect(writes(core)).toBe('tail -n 50 /var/log/syslog\r'));
  });

  it('asks before executing a dangerous command; cancel sends nothing', async () => {
    const core = installFakeCore();
    await useLayout.getState().newTab({ type: 'local', shellId: null });
    render(<SnippetRunDialog />);
    const user = userEvent.setup();
    startSnippet(snippet('rm -rf /tmp/build'), true);
    let dialog = await screen.findByRole('dialog', { name: 'Опасная команда' });
    expect(dialog).toHaveTextContent('рекурсивное удаление');
    await user.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    expect(writes(core)).toBe('');

    startSnippet(snippet('rm -rf /tmp/build'), true);
    dialog = await screen.findByRole('dialog', { name: 'Опасная команда' });
    await user.click(within(dialog).getByRole('button', { name: 'Выполнить' }));
    await waitFor(() => expect(writes(core)).toBe('rm -rf /tmp/build\r'));
  });

  it('inserting never asks and never presses Enter', async () => {
    const core = installFakeCore();
    await useLayout.getState().newTab({ type: 'local', shellId: null });
    render(<SnippetRunDialog />);
    startSnippet(snippet('rm -rf /tmp/build'), false);
    await waitFor(() => expect(writes(core)).toBe('rm -rf /tmp/build'));
    expect(core.calls.some((c) => c.cmd === 'command_assess')).toBe(false);
  });
});

describe('snippets import/export with native dialogs', () => {
  const JSON_FILTER = [{ name: 'Сниппеты Nexus (JSON)', extensions: ['json'] }];

  function core(answers: Record<string, unknown>) {
    const calls: { cmd: string; args: unknown }[] = [];
    mockIPC((cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'local_home') return '/home/u';
      if (cmd in answers) return answers[cmd];
      throw new Error(`unexpected ${cmd}`);
    });
    return calls;
  }

  beforeEach(() => {
    useSnippets.setState({ snippets: [], loaded: false });
  });

  it('import: «Выбрать…» opens the file dialog, the chosen path goes to the core', async () => {
    const calls = core({
      snippets_list: [],
      'plugin:dialog|open': '/media/usb/team.json',
      snippets_import: 3,
    });
    render(<SnippetsView />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Импорт' }));
    const dialog = screen.getByRole('dialog', { name: 'Импорт сниппетов' });
    const input = within(dialog).getByLabelText('Файл (полный путь)');
    await waitFor(() => expect(input).toHaveValue('/home/u/nexus-snippets.json'));
    await user.click(within(dialog).getByRole('button', { name: 'Выбрать…' }));
    await waitFor(() => expect(input).toHaveValue('/media/usb/team.json'));
    expect(calls.find((c) => c.cmd === 'plugin:dialog|open')?.args).toEqual({
      options: {
        title: 'Импорт сниппетов',
        defaultPath: '/home/u/nexus-snippets.json',
        filters: JSON_FILTER,
        multiple: false,
        directory: false,
      },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Импортировать' }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'snippets_import')?.args).toEqual({
        path: '/media/usb/team.json',
      }),
    );
  });

  it('export: the save dialog fills the path; cancel keeps the typed one', async () => {
    const calls = core({
      snippets_list: [snippet('df -h', 'Диск')],
      'plugin:dialog|save': null,
      snippets_export: 1,
    });
    render(<SnippetsView />);
    const user = userEvent.setup();
    await screen.findByRole('listitem', { name: 'Диск' });
    await user.click(screen.getByRole('button', { name: 'Экспорт' }));
    const dialog = screen.getByRole('dialog', { name: 'Экспорт сниппетов' });
    const input = within(dialog).getByLabelText('Файл (полный путь)');
    await waitFor(() => expect(input).toHaveValue('/home/u/nexus-snippets.json'));
    await user.clear(input);
    await user.type(input, '/srv/backup/s.json');
    await user.click(within(dialog).getByRole('button', { name: 'Выбрать…' }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'plugin:dialog|save')?.args).toEqual({
        options: {
          title: 'Экспорт сниппетов',
          defaultPath: '/srv/backup/s.json',
          filters: JSON_FILTER,
          canCreateDirectories: true,
        },
      }),
    );
    // Cancelled: the power user's typed path stays.
    expect(input).toHaveValue('/srv/backup/s.json');
    await user.click(within(dialog).getByRole('button', { name: 'Экспортировать' }));
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'snippets_export')?.args).toEqual({
        path: '/srv/backup/s.json',
      }),
    );
  });
});

describe('snippet row context menu', () => {
  beforeEach(() => {
    useSnippets.setState({ snippets: [], loaded: false });
    resetMenus();
  });
  afterEach(() => setConfirmHandlerForTesting(null));

  it('favourites, edits, and deletes only after confirmation', async () => {
    const core = installFakeCore();
    core.setSnippets([snippet('df -h', 'Диск') as never]);
    render(<SnippetsView />);
    const row = await screen.findByRole('listitem', { name: 'Диск' });
    fireEvent.contextMenu(row);
    await waitFor(() =>
      expect(menuLabels()).toEqual([
        'Вставить в терминал',
        'Выполнить',
        '---',
        'Изменить…',
        'В избранное',
        '---',
        'Удалить',
      ]),
    );

    chooseMenuItem('В избранное');
    await waitFor(() =>
      expect(core.calls.find((c) => c.cmd === 'snippet_update')?.args).toMatchObject({
        id: 'id-Диск',
        input: { favorite: true, command: 'df -h' },
      }),
    );

    chooseMenuItem('Изменить…');
    expect(await screen.findByRole('dialog', { name: 'Сниппет «Диск»' })).toBeInTheDocument();

    const asked: string[] = [];
    setConfirmHandlerForTesting((req) => {
      asked.push(req.title);
      return false;
    });
    chooseMenuItem('Удалить');
    await waitFor(() => expect(asked).toEqual(['Удалить сниппет «Диск»?']));
    expect(core.calls.some((c) => c.cmd === 'snippet_delete')).toBe(false);
    setConfirmHandlerForTesting(() => true);
    chooseMenuItem('Удалить');
    await waitFor(() => expect(core.calls.some((c) => c.cmd === 'snippet_delete')).toBe(true));
  });
});
