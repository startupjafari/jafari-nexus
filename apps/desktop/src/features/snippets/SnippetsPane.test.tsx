import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Snippet } from '@jafari-terminal/shared-types';

import { runAction } from '../../app/actions';
import { setConfirmHandlerForTesting } from '../../app/confirm';
import { chooseMenuItem, menuLabels, resetMenus } from '../../test/nativeMenu';
import { installFakeCore } from '../../test/fakeCore';
import { useSnippets } from '../../stores/snippets';
import { useUi } from '../../stores/ui';
import { PANE_WIDTH_DEFAULT, useSnippetsPane } from './paneStore';
import { startSnippet } from './run';
import { SnippetsPane } from './SnippetsPane';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));
vi.mock('./run', () => ({ startSnippet: vi.fn() }));

const run = vi.mocked(startSnippet);

const snippet = (name: string, command: string, extra: Partial<Snippet> = {}): Snippet => ({
  id: `id-${name}`,
  name,
  description: '',
  command,
  category: 'ops',
  tags: [],
  favorite: false,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

const DISK = snippet('Диск', 'df -h', { tags: ['disk'] });
const LOGS = snippet('Логи', 'journalctl -f\n# second line');
const UPTIME = snippet('Аптайм', 'uptime', { category: '' });

function seed(list: Snippet[] = [DISK, LOGS, UPTIME]) {
  const core = installFakeCore();
  core.setSnippets(list as never[]);
  return core;
}

const row = (name: string) => screen.findByRole('treeitem', { name });

function resetPane(open = true) {
  localStorage.clear();
  useSnippetsPane.setState({
    open,
    width: PANE_WIDTH_DEFAULT,
    onlyFavorites: false,
    collapsed: [],
    pendingNew: false,
    pendingFocus: false,
  });
}

beforeEach(() => {
  resetPane();
  resetMenus();
  run.mockClear();
  useSnippets.setState({ snippets: [], loaded: false });
  useUi.setState({ view: 'terminals', pendingCreate: null });
});
afterEach(() => setConfirmHandlerForTesting(null));

describe('snippets pane', () => {
  it('lists categories as folding groups with the name and a command preview', async () => {
    seed();
    render(<SnippetsPane />);
    const pane = screen.getByRole('complementary', { name: 'Панель сниппетов' });
    expect(within(pane).getByRole('heading', { name: 'Сниппеты' })).toBeInTheDocument();
    const logs = await row('Логи');
    // The first line only.
    expect(logs).toHaveTextContent('journalctl -f');
    expect(logs).not.toHaveTextContent('second line');
    const ops = screen.getByRole('treeitem', { name: 'ops' });
    expect(ops).toHaveAttribute('aria-expanded', 'true');
    // Without a category: last, under its own header.
    const labels = screen.getAllByRole('treeitem').map((el) => el.getAttribute('aria-label'));
    expect(labels).toEqual(['ops', 'Диск', 'Логи', 'Без категории', 'Аптайм']);

    await userEvent.setup().click(ops);
    expect(ops).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('treeitem', { name: 'Диск' })).toBeNull();
    expect(pane).toHaveTextContent(/Enter — вставить · Ctrl\+Enter — выполнить/);
  });

  it('a list without categories has no group headers', async () => {
    seed([UPTIME, { ...LOGS, category: '' }]);
    render(<SnippetsPane />);
    await row('Аптайм');
    expect(screen.queryByRole('treeitem', { name: 'Без категории' })).toBeNull();
    expect(screen.getByRole('treeitem', { name: 'Логи' })).toHaveAttribute('aria-level', '1');
  });

  it('filters by text and #tag, opening folded groups while searching', async () => {
    seed();
    useSnippetsPane.setState({ collapsed: ['ops'] });
    render(<SnippetsPane />);
    await row('Аптайм');
    expect(screen.queryByRole('treeitem', { name: 'Диск' })).toBeNull();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Поиск сниппетов'), '#disk');
    expect(await row('Диск')).toBeInTheDocument();
    expect(screen.queryByRole('treeitem', { name: 'Логи' })).toBeNull();
    expect(screen.queryByRole('treeitem', { name: 'Аптайм' })).toBeNull();
    // Esc clears the search first.
    await user.keyboard('{Escape}');
    expect(screen.getByLabelText('Поиск сниппетов')).toHaveValue('');
    await user.type(screen.getByLabelText('Поиск сниппетов'), 'nothing-like-this');
    expect(screen.getByText('Ничего не найдено')).toBeInTheDocument();
  });

  it('Enter and double click insert, Ctrl+Enter runs — as in the picker', async () => {
    seed();
    render(<SnippetsPane />);
    const disk = await row('Диск');
    disk.focus();
    fireEvent.keyDown(disk, { key: 'Enter' });
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ id: DISK.id }), false);
    fireEvent.keyDown(disk, { key: 'Enter', ctrlKey: true });
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ id: DISK.id }), true);
    fireEvent.keyDown(disk, { key: 'Enter', metaKey: true });
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ id: DISK.id }), true);
    fireEvent.doubleClick(screen.getByRole('treeitem', { name: 'Логи' }));
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ id: LOGS.id }), false);

    // Enter in the search field takes the first match.
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Поиск сниппетов'), 'upt');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ id: UPTIME.id }), true);
    expect(run).toHaveBeenCalledTimes(5);
  });

  it('moves through the tree with the arrow keys and folds groups', async () => {
    seed();
    render(<SnippetsPane />);
    await row('Диск');
    const user = userEvent.setup();
    await user.click(screen.getByLabelText('Поиск сниппетов'));
    await user.keyboard('{ArrowDown}');
    const ops = screen.getByRole('treeitem', { name: 'ops' });
    expect(ops).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(ops).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard('{ArrowRight}');
    expect(ops).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('treeitem', { name: 'Диск' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('treeitem', { name: 'Логи' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(ops).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('treeitem', { name: 'Аптайм' })).toHaveFocus();
    await user.keyboard('{Home}{ArrowUp}');
    expect(screen.getByLabelText('Поиск сниппетов')).toHaveFocus();
    // One tab stop for the whole tree.
    const stops = screen.getAllByRole('treeitem').filter((el) => el.tabIndex === 0);
    expect(stops).toHaveLength(1);
  });

  it('row context menu: insert, run, edit, favourite, delete after confirmation', async () => {
    const core = seed();
    render(<SnippetsPane />);
    fireEvent.contextMenu(await row('Диск'));
    await waitFor(() =>
      expect(menuLabels()).toEqual([
        'Вставить',
        'Выполнить',
        '---',
        'Изменить…',
        'В избранное',
        '---',
        'Удалить',
      ]),
    );
    chooseMenuItem('Вставить');
    await waitFor(() =>
      expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ id: DISK.id }), false),
    );
    chooseMenuItem('Выполнить');
    await waitFor(() =>
      expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ id: DISK.id }), true),
    );

    chooseMenuItem('В избранное');
    await waitFor(() =>
      expect(core.calls.find((c) => c.cmd === 'snippet_update')?.args).toMatchObject({
        id: DISK.id,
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

  it('«+» creates a snippet through the form (tags split, validation shown)', async () => {
    const core = seed([]);
    render(<SnippetsPane />);
    expect(await screen.findByText('Сниппетов пока нет')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Новый сниппет' }));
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
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(useSnippetsPane.getState().pendingNew).toBe(false);
  });

  it('«…» menu: favourites only (a kept check item); no export without snippets', async () => {
    seed([DISK, { ...LOGS, favorite: true }]);
    render(<SnippetsPane />);
    await row('Диск');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Меню сниппетов' }));
    await waitFor(() =>
      expect(menuLabels()).toEqual(['Импорт…', 'Экспорт…', '---', '☐ Показать только избранные']),
    );
    chooseMenuItem('Показать только избранные');
    await waitFor(() => expect(screen.queryByRole('treeitem', { name: 'Диск' })).toBeNull());
    expect(screen.getByRole('treeitem', { name: 'Логи' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('jafari-terminal.snippetsPane')!)).toMatchObject({
      onlyFavorites: true,
    });
    await user.click(screen.getByRole('button', { name: 'Меню сниппетов' }));
    await waitFor(() => expect(menuLabels().at(-1)).toBe('✓ Показать только избранные'));

    useSnippets.setState({ snippets: [] });
    await user.click(screen.getByRole('button', { name: 'Меню сниппетов' }));
    await waitFor(() =>
      expect(menuLabels()).toEqual(['Импорт…', '---', '✓ Показать только избранные']),
    );
  });

  it('the pane over the terminal in a narrow window; Esc hides it there', async () => {
    seed();
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      render(<SnippetsPane />);
      const pane = screen.getByRole('complementary', { name: 'Панель сниппетов' });
      expect(pane).toHaveAttribute('data-overlay');
      expect(pane.className).toMatch(/\babsolute\b/);
      const disk = await row('Диск');
      disk.focus();
      fireEvent.keyDown(disk, { key: 'Escape' });
      expect(useSnippetsPane.getState().open).toBe(false);
      expect(screen.queryByRole('complementary')).toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });

  it('beside the terminal in a wide window: Esc leaves the pane open', async () => {
    seed();
    render(<SnippetsPane />);
    const pane = screen.getByRole('complementary', { name: 'Панель сниппетов' });
    expect(pane).not.toHaveAttribute('data-overlay');
    fireEvent.keyDown(await row('Диск'), { key: 'Escape' });
    expect(useSnippetsPane.getState().open).toBe(true);
  });

  it('resizes from its left edge within 240–420 px and keeps the width', async () => {
    seed();
    render(<SnippetsPane />);
    const pane = screen.getByRole('complementary', { name: 'Панель сниппетов' });
    const edge = screen.getByRole('separator', { name: 'Ширина панели сниппетов' });
    expect(edge).toHaveAttribute('aria-valuenow', String(PANE_WIDTH_DEFAULT));
    fireEvent.keyDown(edge, { key: 'ArrowLeft' });
    expect(pane.style.width).toBe(`${PANE_WIDTH_DEFAULT + 16}px`);
    fireEvent.keyDown(edge, { key: 'End' });
    expect(edge).toHaveAttribute('aria-valuenow', '420');
    fireEvent.keyDown(edge, { key: 'ArrowLeft' });
    expect(edge).toHaveAttribute('aria-valuenow', '420');
    // Dragging: the pointer moves right, the pane narrows (down to the minimum).
    fireEvent.pointerDown(edge, { button: 0, clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(edge, { clientX: 560, pointerId: 1 });
    expect(edge).toHaveAttribute('aria-valuenow', '360');
    fireEvent.pointerMove(edge, { clientX: 900, pointerId: 1 });
    fireEvent.pointerUp(edge, { pointerId: 1 });
    expect(edge).toHaveAttribute('aria-valuenow', '240');
    expect(JSON.parse(localStorage.getItem('jafari-terminal.snippetsPane')!)).toMatchObject({
      width: 240,
    });
  });
});

describe('snippets pane visibility', () => {
  it('«Панель сниппетов» toggles it; from another view it shows it there', async () => {
    seed();
    resetPane(false);
    render(<SnippetsPane />);
    expect(screen.queryByRole('complementary')).toBeNull();
    await act(() => runAction({ type: 'toggleSnippetsPane' }));
    const search = await screen.findByLabelText('Поиск сниппетов');
    // Opened from the keyboard or a menu: ready to type.
    expect(search).toHaveFocus();
    expect(JSON.parse(localStorage.getItem('jafari-terminal.snippetsPane')!)).toMatchObject({
      open: true,
    });
    await act(() => runAction({ type: 'toggleSnippetsPane' }));
    expect(screen.queryByRole('complementary')).toBeNull();

    useUi.setState({ view: 'settings' });
    useSnippetsPane.setState({ open: true });
    await act(() => runAction({ type: 'toggleSnippetsPane' }));
    expect(useUi.getState().view).toBe('terminals');
    expect(useSnippetsPane.getState().open).toBe(true);
  });

  it('«Создать → Сниппет…» opens the pane with the new-snippet form', async () => {
    seed();
    resetPane(false);
    useUi.setState({ view: 'servers' });
    render(<SnippetsPane />);
    await act(() => runAction({ type: 'create', what: 'snippet' }));
    expect(await screen.findByRole('dialog', { name: 'Новый сниппет' })).toBeInTheDocument();
    expect(useUi.getState().view).toBe('terminals');
    expect(useUi.getState().pendingCreate).toBeNull();
  });
});

describe('snippets import/export with native dialogs', () => {
  const JSON_FILTER = [{ name: 'Сниппеты Jafari Terminal (JSON)', extensions: ['json'] }];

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

  async function openFromMenu(item: string) {
    await userEvent.setup().click(screen.getByRole('button', { name: 'Меню сниппетов' }));
    await waitFor(() => expect(menuLabels()).toContain(item));
    chooseMenuItem(item);
  }

  it('Импорт…: «Выбрать…» opens the file dialog, the chosen path goes to the core', async () => {
    const calls = core({
      snippets_list: [],
      'plugin:dialog|open': '/media/usb/team.json',
      snippets_import: 3,
    });
    render(<SnippetsPane />);
    await screen.findByText('Сниппетов пока нет');
    await openFromMenu('Импорт…');
    const dialog = await screen.findByRole('dialog', { name: 'Импорт сниппетов' });
    const user = userEvent.setup();
    const input = within(dialog).getByLabelText('Файл (полный путь)');
    await waitFor(() => expect(input).toHaveValue('/home/u/jafari-terminal-snippets.json'));
    await user.click(within(dialog).getByRole('button', { name: 'Выбрать…' }));
    await waitFor(() => expect(input).toHaveValue('/media/usb/team.json'));
    expect(calls.find((c) => c.cmd === 'plugin:dialog|open')?.args).toEqual({
      options: {
        title: 'Импорт сниппетов',
        defaultPath: '/home/u/jafari-terminal-snippets.json',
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

  it('Экспорт…: the save dialog fills the path; cancel keeps the typed one', async () => {
    const calls = core({
      snippets_list: [DISK],
      'plugin:dialog|save': null,
      snippets_export: 1,
    });
    render(<SnippetsPane />);
    await row('Диск');
    await openFromMenu('Экспорт…');
    const dialog = await screen.findByRole('dialog', { name: 'Экспорт сниппетов' });
    const user = userEvent.setup();
    const input = within(dialog).getByLabelText('Файл (полный путь)');
    await waitFor(() => expect(input).toHaveValue('/home/u/jafari-terminal-snippets.json'));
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
