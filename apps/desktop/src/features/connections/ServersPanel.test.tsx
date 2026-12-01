import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { useGroups } from '../../stores/groups';
import { useProfiles } from '../../stores/profiles';
import { runAction } from '../../app/actions';
import { useUi } from '../../stores/ui';
import { choose } from '../../test/choose';
import { ConnectionsView } from './ConnectionsView';
import { installFakeCore } from '../../test/fakeCore';
import { ServersPanel } from './ServersPanel';

describe('ServersPanel', () => {
  it('creates an SSH profile from the dialog', async () => {
    const core = installFakeCore([{ id: 'g1', name: 'Production' }]);
    await useGroups.getState().load();
    await useProfiles.getState().load();
    render(<ServersPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Сервер' }));
    const dialog = screen.getByRole('dialog', { name: 'Новый сервер' });
    await user.type(within(dialog).getByLabelText('Хост'), 'web1.example.com');
    await user.type(within(dialog).getByLabelText('Пользователь'), 'deploy');
    await choose(user, within(dialog).getByLabelText('Группа'), 'Production');
    await choose(user, within(dialog).getByLabelText('Аутентификация'), 'ssh-agent');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));

    await waitFor(() => expect(screen.getByText('web1.example.com')).toBeInTheDocument());
    const call = core.calls.find((c) => c.cmd === 'profile_create');
    expect(call?.args).toMatchObject({
      input: {
        host: 'web1.example.com',
        username: 'deploy',
        groupId: 'g1',
        authMethod: 'agent',
        port: 22,
      },
    });
    // No secret field ever leaves the profile form.
    expect(JSON.stringify(call?.args)).not.toMatch(/password"/i);
  });

  it('shows server-side validation next to the field', async () => {
    installFakeCore();
    await useProfiles.getState().load();
    render(<ServersPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Сервер' }));
    const dialog = screen.getByRole('dialog', { name: 'Новый сервер' });
    await user.type(within(dialog).getByLabelText('Хост'), '-oProxyCommand=x');
    await user.type(within(dialog).getByLabelText('Пользователь'), 'u');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('invalid host');
  });
});

describe('palette "Добавить сервер"', () => {
  it('opens Connections → Servers with the new-server dialog', async () => {
    installFakeCore([]);
    await useProfiles.getState().load();
    useUi.setState({ view: 'terminals', connectionsTab: 'history', pendingCreate: null });
    await runAction({ type: 'create', what: 'server' });
    expect(useUi.getState().view).toBe('connections');
    expect(useUi.getState().connectionsTab).toBe('servers');
    render(<ConnectionsView />);
    expect(await screen.findByRole('dialog', { name: 'Новый сервер' })).toBeInTheDocument();
    expect(useUi.getState().pendingCreate).toBeNull();
  });
});
