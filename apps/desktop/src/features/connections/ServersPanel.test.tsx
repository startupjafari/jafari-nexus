import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionInfo, SshProfile } from '@jafari-nexus/shared-types';

import { setConfirmHandlerForTesting } from '../../app/confirm';
import { useGroups } from '../../stores/groups';
import { useLayout } from '../../stores/layout';
import { useProfiles } from '../../stores/profiles';
import { useSessions } from '../../stores/sessions';
import { chooseMenuItem, menuLabels, resetMenus } from '../../test/nativeMenu';
import { runAction } from '../../app/actions';
import { useUi } from '../../stores/ui';
import { choose } from '../../test/choose';
import { ConnectionsView } from './ConnectionsView';
import { installFakeCore } from '../../test/fakeCore';
import { ServersPanel } from './ServersPanel';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));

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

describe('server row context menu', () => {
  const profile = (over: Partial<SshProfile>): SshProfile => ({
    id: 'p1',
    name: 'web',
    groupId: null,
    host: 'web1',
    port: 22,
    username: 'deploy',
    authMethod: 'password',
    keyPath: '',
    passwordSaved: false,
    jumpProfileId: null,
    keepaliveSecs: 30,
    keepaliveMax: 3,
    connectTimeoutSecs: 15,
    autoReconnect: true,
    termType: 'xterm-256color',
    notes: '',
    createdAt: 1,
    updatedAt: 1,
    lastConnectedAt: null,
    favorite: false,
    ...over,
  });
  const sshSession = (id: string, state: SessionInfo['state']): SessionInfo => ({
    id,
    kind: {
      type: 'ssh',
      profileId: 'p1',
      profileName: 'web',
      host: 'web1',
      port: 22,
      username: 'deploy',
      viaJump: false,
    },
    title: 'web',
    state,
    exit: null,
    error: null,
    createdAt: 1,
    revision: 1,
    logging: null,
  });

  let calls: { cmd: string; args: Record<string, unknown> }[] = [];
  const asked: string[] = [];
  let answer = true;

  function serve(profiles: SshProfile[]) {
    calls = [];
    mockIPC((cmd, args) => {
      const a = (args ?? {}) as Record<string, unknown>;
      calls.push({ cmd, args: a });
      switch (cmd) {
        case 'profiles_list':
          return profiles;
        case 'profile_update':
        case 'profile_create':
          return { ...profiles[0], ...(a.input as object), id: 'p9' };
        case 'sftp_open':
          return { id: 'b1', sessionId: a.sessionId, home: '/srv' };
        case 'sftp_list':
          return [];
        default:
          return null;
      }
    });
    useProfiles.setState({ profiles, loaded: true });
  }
  const called = (cmd: string) => calls.filter((c) => c.cmd === cmd);

  beforeEach(() => {
    resetMenus();
    asked.length = 0;
    answer = true;
    setConfirmHandlerForTesting((req) => {
      asked.push(req.title);
      return answer;
    });
    useGroups.setState({
      loaded: true,
      groups: [
        {
          id: 'g1',
          name: 'Prod',
          color: '#ef4444',
          icon: 'server',
          description: '',
          sortOrder: 0,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    });
    useSessions.setState({ sessions: {} });
  });
  afterEach(() => setConfirmHandlerForTesting(null));

  it('lists what applies to the server', async () => {
    serve([
      profile({}),
      profile({ id: 'p2', name: 'db', groupId: 'g1', favorite: true, passwordSaved: true }),
    ]);
    render(<ServersPanel />);
    fireEvent.contextMenu(screen.getByRole('listitem', { name: 'web' }));
    await waitFor(() =>
      expect(menuLabels()).toEqual([
        'Подключить',
        'Открыть SFTP',
        '---',
        'Изменить…',
        'Дублировать',
        'В избранное',
        'Переместить в группу ▸',
        '  ✓ Без группы',
        '  ☐ Prod',
        '---',
        'Удалить',
      ]),
    );

    resetMenus();
    // A favourite is listed twice (Избранное and its group); either row has the menu.
    fireEvent.contextMenu(screen.getAllByRole('listitem', { name: 'db' })[0]!);
    await waitFor(() => expect(menuLabels()).toContain('Убрать из избранного'));
    expect(menuLabels()).toContain('Забыть пароль');
    expect(menuLabels()).toEqual(expect.arrayContaining(['  ☐ Без группы', '  ✓ Prod']));
  });

  it('moves, duplicates and deletes only after confirmation', async () => {
    serve([profile({})]);
    render(<ServersPanel />);
    const row = screen.getByRole('listitem', { name: 'web' });

    fireEvent.contextMenu(row);
    await waitFor(() => expect(menuLabels()).not.toEqual([]));
    chooseMenuItem('Переместить в группу', 'Prod');
    await waitFor(() => expect(called('profile_update')).toHaveLength(1));
    expect(called('profile_update')[0]?.args).toMatchObject({
      id: 'p1',
      input: { groupId: 'g1', host: 'web1', name: 'web' },
    });

    chooseMenuItem('Дублировать');
    await waitFor(() => expect(called('profile_create')).toHaveLength(1));
    expect(called('profile_create')[0]?.args).toMatchObject({
      input: { name: 'web (копия)', host: 'web1', username: 'deploy' },
    });

    answer = false;
    chooseMenuItem('Удалить');
    await waitFor(() => expect(asked).toEqual(['Удалить сервер «web»?']));
    expect(called('profile_delete')).toHaveLength(0);
    answer = true;
    chooseMenuItem('Удалить');
    await waitFor(() => expect(called('profile_delete')).toHaveLength(1));
  });

  it('opens SFTP over a connected session, or after connecting', async () => {
    serve([profile({})]);
    useSessions.setState({ sessions: { s1: sshSession('s1', 'connected') } });
    render(<ServersPanel />);
    fireEvent.contextMenu(screen.getByRole('listitem', { name: 'web' }));
    await waitFor(() => expect(menuLabels()).not.toEqual([]));
    chooseMenuItem('Открыть SFTP');
    await waitFor(() => expect(called('sftp_open')[0]?.args).toEqual({ sessionId: 's1' }));
    expect(useUi.getState().view).toBe('files');

    // No session yet: a tab connects first, SFTP follows once it is connected.
    useSessions.setState({ sessions: {} });
    const original = useLayout.getState().newTab;
    useLayout.setState({
      newTab: async () =>
        useSessions.setState({ sessions: { s2: sshSession('s2', 'connecting') } }),
    });
    try {
      chooseMenuItem('Открыть SFTP');
      await waitFor(() => expect(useUi.getState().view).toBe('terminals'));
      await new Promise((r) => setTimeout(r, 0));
      expect(called('sftp_open')).toHaveLength(1);
      useSessions.setState({ sessions: { s2: sshSession('s2', 'connected') } });
      await waitFor(() => expect(called('sftp_open')[1]?.args).toEqual({ sessionId: 's2' }));
      expect(useUi.getState().view).toBe('files');
    } finally {
      useLayout.setState({ newTab: original });
    }
  });
});
