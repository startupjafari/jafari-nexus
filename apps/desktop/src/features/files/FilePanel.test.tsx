import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileEntry } from '@jafari-nexus/shared-types';

import { setConfirmHandlerForTesting, type ConfirmRequest } from '../../app/confirm';
import { useFiles, type PanelState } from '../../stores/files';
import { chooseMenuItem, menuLabels, resetMenus, shownMenus } from '../../test/nativeMenu';
import { FilePanel } from './FilePanel';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));

const entry = (name: string, kind: FileEntry['kind'] = 'file'): FileEntry => ({
  name,
  path: `/home/me/${name}`,
  kind,
  size: 1,
  modified: 1,
  permissions: kind === 'dir' ? 0o755 : 0o644,
  linkTarget: null,
});

const panel = (p: Partial<PanelState> = {}): PanelState => ({
  path: '',
  entries: [],
  selected: [],
  cursor: null,
  loading: false,
  error: null,
  ...p,
});

const ENTRIES = [entry('docs', 'dir'), entry('a.txt'), entry('b.txt')];

describe('file panel context menu', () => {
  let calls: { cmd: string; args: Record<string, unknown> }[] = [];
  const asked: ConfirmRequest[] = [];
  let answer = true;

  beforeEach(() => {
    resetMenus();
    calls = [];
    asked.length = 0;
    answer = true;
    mockIPC((cmd, args) => {
      calls.push({ cmd, args: (args ?? {}) as Record<string, unknown> });
      if (cmd === 'local_list') return ENTRIES;
      if (cmd === 'transfer_upload') return [];
      return null;
    });
    setConfirmHandlerForTesting((req) => {
      asked.push(req);
      return answer;
    });
    useFiles.setState({
      browser: null,
      disconnected: false,
      transfers: {},
      policy: 'ask',
      local: panel({ path: '/home/me', entries: ENTRIES }),
      remote: panel(),
    });
  });
  afterEach(() => setConfirmHandlerForTesting(null));

  const renderLocal = () => {
    render(<FilePanel side="local" title="Этот компьютер" />);
    return screen.getByRole('listbox', { name: 'Файлы: Этот компьютер' });
  };
  const option = (list: HTMLElement, name: string) =>
    within(list)
      .getAllByRole('option')
      .find((o) => o.textContent?.includes(name))!;

  it('right click selects the row; items follow what it is', async () => {
    const list = renderLocal();
    fireEvent.contextMenu(option(list, 'a.txt'));
    expect(useFiles.getState().local.selected).toEqual(['/home/me/a.txt']);
    // No SFTP open: nothing to upload to.
    await waitFor(() =>
      expect(menuLabels()).toEqual(['Переименовать…', 'Новая папка…', 'Права…', '---', 'Удалить']),
    );

    useFiles.setState({ browser: { id: 'b1', sessionId: 's1', home: '/srv' } });
    resetMenus();
    fireEvent.contextMenu(option(list, 'docs'));
    await waitFor(() =>
      expect(menuLabels()).toEqual([
        'Открыть',
        'Загрузить на сервер',
        '---',
        'Переименовать…',
        'Новая папка…',
        'Права…',
        '---',
        'Удалить',
      ]),
    );
    chooseMenuItem('Переименовать…');
    expect(await screen.findByRole('dialog', { name: 'Переименовать' })).toBeInTheDocument();
  });

  it('acts on the whole multi-selection; delete asks natively first', async () => {
    useFiles.setState({ browser: { id: 'b1', sessionId: 's1', home: '/srv' } });
    const list = renderLocal();
    useFiles.getState().select('local', '/home/me/a.txt', 'single');
    useFiles.getState().select('local', '/home/me/b.txt', 'toggle');
    fireEvent.contextMenu(option(list, 'b.txt'));
    expect(useFiles.getState().local.selected).toHaveLength(2);
    await waitFor(() =>
      expect(menuLabels()).toEqual([
        'Загрузить на сервер',
        '---',
        'Новая папка…',
        '---',
        'Удалить',
      ]),
    );

    chooseMenuItem('Загрузить на сервер');
    await waitFor(() =>
      expect(calls.find((c) => c.cmd === 'transfer_upload')?.args).toMatchObject({
        localPaths: ['/home/me/a.txt', '/home/me/b.txt'],
      }),
    );

    answer = false;
    chooseMenuItem('Удалить');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toMatchObject({ title: 'Удалить объекты (2)?', action: 'Удалить' });
    expect(calls.some((c) => c.cmd === 'local_remove')).toBe(false);

    answer = true;
    chooseMenuItem('Удалить');
    await waitFor(() =>
      expect(calls.filter((c) => c.cmd === 'local_remove').map((c) => c.args.path)).toEqual([
        '/home/me/a.txt',
        '/home/me/b.txt',
      ]),
    );
  });

  it('empty space has the folder menu; the keyboard opens the selection menu', async () => {
    const list = renderLocal();
    fireEvent.contextMenu(list);
    await waitFor(() => expect(menuLabels()).toEqual(['Новая папка…', 'Обновить']));

    resetMenus();
    useFiles.getState().select('local', '/home/me/docs', 'single');
    fireEvent.keyDown(list, { key: 'F10', shiftKey: true });
    await waitFor(() => expect(menuLabels()[0]).toBe('Открыть'));

    // Delete (the key) goes through the same native confirmation.
    fireEvent.keyDown(list, { key: 'Delete' });
    await waitFor(() => expect(asked[0]?.title).toBe('Удалить «docs»?'));
    expect(asked[0]?.message).toContain('вместе со всем содержимым');
  });

  it('a closed remote panel has no menu', async () => {
    render(<FilePanel side="remote" title="Сервер" disabled />);
    fireEvent.contextMenu(screen.getByRole('listbox', { name: 'Файлы: Сервер' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(shownMenus).toHaveLength(0);
  });
});
