import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { beforeEach, describe, expect, it } from 'vitest';

import { TooltipProvider } from '../../shared/ui/tooltip';
import { useGroups } from '../../stores/groups';
import { useProfiles } from '../../stores/profiles';
import { useSessions } from '../../stores/sessions';
import { useToasts } from '../../stores/toasts';
import { useTunnels } from '../../stores/tunnels';
import type { Sample } from '../metrics/parse';
import { useMetrics } from '../metrics/store';
import { group, profile, sshSession } from '../sidebar/fixtures';
import { HomeView } from './HomeView';

function sample(at: number, over: Partial<Sample> = {}): Sample {
  return {
    at,
    cpu: 69.6,
    mem: 42,
    memUsed: 1024 ** 3,
    memTotal: 2 * 1024 ** 3,
    disk: 40,
    diskUsed: 4 * 1024 ** 3,
    diskSize: 10 * 1024 ** 3,
    load1: 0.2,
    load5: 0.2,
    load15: 0.2,
    rx: 0,
    tx: 0,
    uptime: 3600,
    ...over,
  };
}

const kpi = (name: string) => screen.getByRole('group', { name });
const card = (name: string) => screen.getByRole('group', { name });

describe('Домой', () => {
  let calls: string[] = [];
  beforeEach(() => {
    calls = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      if (cmd === 'profiles_import_ssh_config')
        return { path: '~/.ssh/config', added: 2, skipped: 1 };
      if (cmd === 'profiles_list') return useProfiles.getState().profiles;
      return null;
    });
    useToasts.setState({ toasts: [] });
    const now = Date.now();
    useProfiles.setState({
      loaded: true,
      profiles: [
        profile({ id: 'web', groupId: 'prod', lastConnectedAt: 3 }),
        profile({ id: 'db', groupId: 'prod', lastConnectedAt: 2 }),
        profile({ id: 'new' }),
      ],
    });
    // An empty group holds no servers: not counted.
    useGroups.setState({
      loaded: true,
      groups: [group({ id: 'prod', name: 'Production' }), group({ id: 'empty' })],
    });
    useSessions.setState({
      sessions: {
        s1: sshSession('s1', 'web', 'connected'),
        s2: sshSession('s2', 'db', 'error'),
        l1: {
          ...sshSession('l1', 'x', 'connected'),
          kind: { type: 'local', shellId: 'bash', shellName: 'bash' },
        },
      },
    });
    useTunnels.setState({
      tunnels: [{ id: 't1' }, { id: 't2' }] as never,
      statuses: { t1: { state: 'running' } } as never,
    });
    useMetrics.setState({
      byProfile: {
        web: { at: now - 5_000, sample: sample(now - 5_000), info: null },
        db: {
          at: now - 3 * 3_600_000,
          sample: sample(now - 3 * 3_600_000, { disk: 95 }),
          info: {
            os: 'Ubuntu 24.04.1 LTS',
            kernel: null,
            cpus: 2,
            shell: null,
            updates: { total: 12, security: 3 },
            hostname: null,
          },
        },
      },
    });
  });

  const renderHome = () =>
    render(
      <TooltipProvider>
        <HomeView />
      </TooltipProvider>,
    );

  it('counts the fleet from the stores, as the status bar does', () => {
    renderHome();
    expect(kpi('Серверы')).toHaveTextContent('3в 1 группе');
    expect(kpi('Онлайн')).toHaveTextContent('1из 3 серверов');
    expect(kpi('Активные сессии')).toHaveTextContent('21 SSH · 1 локальная');
    expect(kpi('Туннели')).toHaveTextContent('1 / 2запущено / всего');
  });

  it('server cards show the chips’ numbers with their age; old data is marked', () => {
    renderHome();
    const web = card('web');
    // 69.6 % reads «70%», as the CPU chip shows it.
    expect(within(web).getByRole('meter', { name: 'CPU' })).toHaveAttribute(
      'aria-valuetext',
      '70%',
    );
    expect(within(web).getByRole('meter', { name: 'Disk' })).toHaveAttribute(
      'aria-valuetext',
      '40%',
    );
    expect(web).toHaveTextContent(/Обновлено \d с назад/);
    const db = card('db');
    expect(db).toHaveTextContent('Данные 3 ч назад');
    expect(db).toHaveTextContent('Ubuntu 24.04.1 LTS');
    expect(card('new')).toHaveTextContent('Нет данных — подключитесь');
  });

  it('lists what needs attention with both update counts and the data age', () => {
    renderHome();
    const section = screen.getByRole('region', { name: 'Требуют внимания' });
    const rows = within(section).getAllByRole('button');
    expect(rows.map((r) => r.textContent)).toEqual([
      'dbДиск / почти заполнен95%3 ч назад',
      'dbОбновления безопасности12 обновлений, из них 3 — безопасности3 ч назад',
    ]);
  });

  it('with no servers, offers adding one or importing ~/.ssh/config', async () => {
    act(() => useProfiles.setState({ profiles: [] }));
    renderHome();
    expect(screen.getByText('Серверов пока нет')).toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /Импорт из ~\/.ssh\/config/ }));
    await waitFor(() =>
      expect(useToasts.getState().toasts.map((t) => t.text)).toEqual([
        'Добавлено 2 сервера; 1 хост уже в списке',
      ]),
    );
    expect(calls).toContain('profiles_import_ssh_config');
  });
});
