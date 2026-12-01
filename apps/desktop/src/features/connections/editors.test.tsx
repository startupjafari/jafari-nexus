import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runAction } from '../../app/actions';
import { useGroups } from '../../stores/groups';
import { useProfiles } from '../../stores/profiles';
import { useToasts } from '../../stores/toasts';
import { useUi } from '../../stores/ui';
import { choose } from '../../test/choose';
import { installFakeCore } from '../../test/fakeCore';
import { ConnectionEditors, editGroup, editProfile, useEditors } from './editors';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));

describe('connection editors', () => {
  beforeEach(() => {
    useEditors.setState({ profile: null, profileGroup: null, group: null, tunnel: null });
    useUi.setState({ view: 'terminals', pendingCreate: null });
    useGroups.setState({ groups: [], loaded: false });
    useToasts.setState({ toasts: [] });
  });

  it('«Создать → Сервер…» opens the dialog over the terminals; no secret leaves the form', async () => {
    const core = installFakeCore([{ id: 'g1', name: 'Production' }]);
    await useGroups.getState().load();
    await useProfiles.getState().load();
    render(<ConnectionEditors />);
    await act(() => runAction({ type: 'create', what: 'server' }));
    const dialog = await screen.findByRole('dialog', { name: 'Новый сервер' });
    expect(useUi.getState()).toMatchObject({ view: 'terminals', pendingCreate: null });

    const user = userEvent.setup();
    await user.type(within(dialog).getByLabelText('Хост'), 'web1.example.com');
    await user.type(within(dialog).getByLabelText('Пользователь'), 'deploy');
    await choose(user, within(dialog).getByLabelText('Группа'), 'Production');
    await choose(user, within(dialog).getByLabelText('Аутентификация'), 'ssh-agent');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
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
    expect(JSON.stringify(call?.args)).not.toMatch(/password"/i);
  });

  it('shows server-side validation next to the field', async () => {
    installFakeCore();
    await useProfiles.getState().load();
    render(<ConnectionEditors />);
    act(() => editProfile('new'));
    const dialog = await screen.findByRole('dialog', { name: 'Новый сервер' });
    const user = userEvent.setup();
    await user.type(within(dialog).getByLabelText('Хост'), '-oProxyCommand=x');
    await user.type(within(dialog).getByLabelText('Пользователь'), 'u');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('invalid host');
  });

  it('creates a group; a taken name stays in the dialog', async () => {
    const core = installFakeCore([{ name: 'Production' }]);
    await useGroups.getState().load();
    render(<ConnectionEditors />);
    await act(() => runAction({ type: 'create', what: 'group' }));
    const user = userEvent.setup();
    let dialog = await screen.findByRole('dialog', { name: 'Новая группа' });
    await user.type(within(dialog).getByLabelText('Название'), 'production');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('already exists');

    const name = within(dialog).getByLabelText('Название');
    await user.clear(name);
    await user.type(name, 'Staging');
    await user.click(within(dialog).getByRole('button', { name: 'Значок database' }));
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(core.groups().find((g) => g.name === 'Staging')?.icon).toBe('database');
    expect(useToasts.getState().toasts.map((t) => t.text)).toContain('Группа «Staging» создана');

    // Rename / colour from the group's menu: the same dialog, filled in.
    act(() => editGroup(useGroups.getState().groups.find((g) => g.name === 'Staging')!));
    dialog = await screen.findByRole('dialog', { name: 'Изменить группу' });
    const field = within(dialog).getByLabelText('Название');
    await user.clear(field);
    await user.type(field, 'Stage');
    await user.click(within(dialog).getByRole('button', { name: `Цвет #ef4444` }));
    await user.click(within(dialog).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() =>
      expect(core.groups().find((g) => g.name === 'Stage')?.color).toBe('#ef4444'),
    );
  });

  it('opens the tunnel dialog over any view', async () => {
    installFakeCore();
    useProfiles.setState({ profiles: [{ id: 'p1', name: 'bastion' } as never] });
    render(<ConnectionEditors />);
    await act(() => runAction({ type: 'create', what: 'tunnel' }));
    expect(await screen.findByRole('dialog', { name: 'Новый туннель' })).toBeInTheDocument();
    expect(useUi.getState().view).toBe('terminals');
  });
});
