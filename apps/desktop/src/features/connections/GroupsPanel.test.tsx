import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setConfirmHandlerForTesting, type ConfirmRequest } from '../../app/confirm';
import { useGroups } from '../../stores/groups';
import { useToasts } from '../../stores/toasts';
import { installFakeCore } from '../../test/fakeCore';
import { chooseMenuItem, menuLabels, resetMenus } from '../../test/nativeMenu';
import { GroupsPanel } from './GroupsPanel';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));

async function renderLoaded() {
  await useGroups.getState().load();
  render(<GroupsPanel />);
}

describe('GroupsPanel', () => {
  const asked: ConfirmRequest[] = [];
  let answer = true;

  beforeEach(() => {
    useGroups.setState({ groups: [], loaded: false });
    useToasts.setState({ toasts: [] });
    resetMenus();
    asked.length = 0;
    answer = true;
    setConfirmHandlerForTesting((req) => {
      asked.push(req);
      return answer;
    });
  });
  afterEach(() => setConfirmHandlerForTesting(null));

  it('creates a group through the dialog', async () => {
    const core = installFakeCore([{ name: 'Production' }]);
    await renderLoaded();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Группа' }));
    const dialog = screen.getByRole('dialog', { name: 'Новая группа' });
    await user.type(within(dialog).getByLabelText('Название'), 'Staging');
    await user.click(within(dialog).getByRole('button', { name: 'Значок database' }));
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));

    await waitFor(() => expect(screen.getByText('Staging')).toBeInTheDocument());
    expect(core.groups().find((g) => g.name === 'Staging')?.icon).toBe('database');
    expect(useToasts.getState().toasts.map((t) => t.text)).toContain('Группа «Staging» создана');
  });

  it('shows a conflict next to the name field and keeps the dialog open', async () => {
    installFakeCore([{ name: 'Production' }]);
    await renderLoaded();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Группа' }));
    const dialog = screen.getByRole('dialog', { name: 'Новая группа' });
    await user.type(within(dialog).getByLabelText('Название'), 'production');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('already exists');
    expect(dialog).toBeInTheDocument();
  });

  it('deletes only after the native confirmation', async () => {
    const core = installFakeCore([{ name: 'Old' }, { name: 'Keep' }]);
    await renderLoaded();
    const user = userEvent.setup();
    answer = false;
    await user.click(screen.getByRole('button', { name: 'Удалить «Old»' }));
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toMatchObject({
      kind: 'destructive',
      title: 'Удалить группу «Old»?',
      action: 'Удалить',
    });
    expect(core.groups()).toHaveLength(2);

    answer = true;
    await user.click(screen.getByRole('button', { name: 'Удалить «Old»' }));
    await waitFor(() => expect(screen.queryByText('Old')).not.toBeInTheDocument());
    expect(core.groups().map((g) => g.name)).toEqual(['Keep']);
  });

  it('has a context menu: edit, delete', async () => {
    const core = installFakeCore([{ name: 'Dev' }, { name: 'Prod' }]);
    await renderLoaded();
    fireEvent.contextMenu(screen.getByRole('listitem', { name: 'Prod' }));
    await waitFor(() => expect(menuLabels()).toEqual(['Изменить…', '---', 'Удалить']));

    chooseMenuItem('Изменить…');
    expect(await screen.findByRole('dialog', { name: 'Изменить группу' })).toBeInTheDocument();

    chooseMenuItem('Удалить');
    await waitFor(() => expect(core.groups().map((g) => g.name)).toEqual(['Dev']));
    expect(asked[0]?.title).toBe('Удалить группу «Prod»?');
  });

  it('edits a group in place', async () => {
    const core = installFakeCore([{ name: 'Dev' }]);
    await renderLoaded();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Изменить «Dev»' }));
    const dialog = screen.getByRole('dialog', { name: 'Изменить группу' });
    const name = within(dialog).getByLabelText('Название');
    await user.clear(name);
    await user.type(name, 'Development');
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(screen.getByText('Development')).toBeInTheDocument());
    expect(core.groups()[0]?.name).toBe('Development');
  });
});
