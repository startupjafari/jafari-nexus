import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { runAction } from '../../app/actions';
import { useGroups } from '../../stores/groups';
import { useProfiles } from '../../stores/profiles';
import { useToasts } from '../../stores/toasts';
import { useUi } from '../../stores/ui';
import { choose } from '../../test/choose';
import { createFakeCore, installFakeCore } from '../../test/fakeCore';
import { ConnectionEditors, editGroup, editProfile, unlockVault, useEditors } from './editors';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));

describe('connection editors', () => {
  beforeEach(() => {
    useEditors.setState({
      profile: null,
      profileGroup: null,
      group: null,
      tunnel: null,
      vaultThen: null,
    });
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

  it('checks the host before sending it; the core refusal shows next to the field', async () => {
    const fake = createFakeCore();
    const calls: string[] = [];
    mockIPC(
      (cmd, args) => {
        calls.push(cmd);
        if (cmd === 'profile_create' && (args as { input: { host: string } }).input.host === 'x;rm')
          throw { code: 'validation.invalid', message: 'invalid host', details: { field: 'host' } };
        return fake.handle(cmd, (args ?? {}) as Record<string, unknown>);
      },
      { shouldMockEvents: true },
    );
    await useProfiles.getState().load();
    render(<ConnectionEditors />);
    act(() => editProfile('new'));
    const dialog = await screen.findByRole('dialog', { name: 'Новый сервер' });
    const user = userEvent.setup();
    const host = within(dialog).getByLabelText('Хост');
    await user.type(host, '-oProxyCommand=x');
    await user.type(within(dialog).getByLabelText('Пользователь'), 'u');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('не с «-»');
    expect(calls).not.toContain('profile_create');

    await user.clear(host);
    await user.type(host, 'x;rm');
    await user.click(within(dialog).getByRole('button', { name: 'Создать' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent('invalid host'),
    );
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

  it('a locked vault is unlocked first, then the action runs', async () => {
    const calls: string[] = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      if (cmd === 'vault_unlock') return { active: 'vault', vaultExists: true, unlocked: true };
      return null;
    });
    render(<ConnectionEditors />);
    let ran = 0;
    act(() => unlockVault(() => (ran += 1)));
    const dialog = await screen.findByRole('dialog', { name: 'Разблокировать хранилище паролей' });
    const user = userEvent.setup();
    await user.type(within(dialog).getByLabelText('Мастер-пароль'), 'correct horse');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(ran).toBe(1));
    expect(calls).toContain('vault_unlock');
    expect(screen.queryByRole('dialog')).toBeNull();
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
