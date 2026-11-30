import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { useGroups } from '../../stores/groups';
import { useToasts } from '../../stores/toasts';
import { installFakeCore } from '../../test/fakeCore';
import { ConnectionsView } from './ConnectionsView';

async function renderLoaded() {
  await useGroups.getState().load();
  render(<ConnectionsView />);
}

describe('ConnectionsView', () => {
  beforeEach(() => {
    useGroups.setState({ groups: [], loaded: false });
    useToasts.setState({ toasts: [] });
  });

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
    expect(dialog).toHaveAttribute('open');
  });

  it('deletes only after confirmation', async () => {
    const core = installFakeCore([{ name: 'Old' }, { name: 'Keep' }]);
    await renderLoaded();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Удалить «Old»' }));
    expect(core.groups()).toHaveLength(2);
    const dialog = screen.getByRole('dialog', { name: 'Удалить группу?' });
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }));
    await waitFor(() => expect(screen.queryByText('Old')).not.toBeInTheDocument());
    expect(core.groups().map((g) => g.name)).toEqual(['Keep']);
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
