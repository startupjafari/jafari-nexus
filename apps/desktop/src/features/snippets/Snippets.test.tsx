import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Snippet } from '@jafari-nexus/shared-types';

import { EMPTY } from '../workspace/layout';
import { useLayout } from '../../stores/layout';
import { useSessions } from '../../stores/sessions';
import { useSnippets } from '../../stores/snippets';
import { installFakeCore } from '../../test/fakeCore';
import { SnippetRunDialog } from './SnippetRunDialog';
import { SnippetsView } from './SnippetsView';
import { startSnippet } from './run';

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
