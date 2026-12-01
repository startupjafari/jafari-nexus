import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TunnelProfile } from '@jafari-nexus/shared-types';

import { setConfirmHandlerForTesting } from '../../app/confirm';
import { useProfiles } from '../../stores/profiles';
import { useTunnels } from '../../stores/tunnels';
import { installFakeCore } from '../../test/fakeCore';
import { chooseMenuItem, menuLabels, resetMenus } from '../../test/nativeMenu';
import { TunnelsPanel, describeTunnel } from './TunnelsPanel';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));

const tunnel = (kind: TunnelProfile['kind']): TunnelProfile => ({
  id: 't1',
  name: 'pg',
  profileId: 'p1',
  kind,
  bindHost: '127.0.0.1',
  bindPort: 15432,
  targetHost: 'db',
  targetPort: 5432,
  autoStart: false,
  createdAt: 1,
  updatedAt: 1,
});

describe('tunnels', () => {
  beforeEach(() => {
    useTunnels.setState({ tunnels: [], statuses: {} });
    useProfiles.setState({ profiles: [{ id: 'p1', name: 'bastion' } as never] });
    resetMenus();
  });
  afterEach(() => setConfirmHandlerForTesting(null));

  it('describes each kind in plain words', () => {
    expect(describeTunnel(tunnel('local'))).toBe('127.0.0.1:15432 → db:5432 (через сервер)');
    expect(describeTunnel(tunnel('remote'))).toContain('на этом компьютере');
    expect(describeTunnel(tunnel('dynamic'))).toBe('SOCKS5 на 127.0.0.1:15432');
  });

  it('starts a tunnel and shows status, listening address and counters', async () => {
    const core = installFakeCore();
    core.setTunnels([tunnel('local')]);
    render(<TunnelsPanel />);
    const row = await screen.findByRole('listitem', { name: 'pg' });
    await userEvent.setup().click(within(row).getByRole('button', { name: 'Старт' }));
    expect(core.calls.find((c) => c.cmd === 'tunnel_start')?.args).toEqual({
      id: 't1',
      credentials: null,
    });
    useTunnels.getState().applyStatus({
      id: 't1',
      state: 'running',
      listening: '127.0.0.1:15432',
      error: null,
      revision: 3,
      stats: { active: 1, total: 4, bytesOut: 2048, bytesIn: 4096, failed: 0 },
    });
    await waitFor(() => expect(within(row).getByRole('status')).toHaveTextContent('работает'));
    expect(row).toHaveTextContent('4 всего');
    expect(within(row).getByRole('button', { name: 'Стоп' })).toBeInTheDocument();
  });

  it('warns when the listener is not on loopback', async () => {
    installFakeCore();
    render(<TunnelsPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Туннель' }));
    const dialog = screen.getByRole('dialog', { name: 'Новый туннель' });
    const host = within(dialog).getByLabelText('Слушать (этот компьютер)');
    await user.clear(host);
    await user.type(host, '0.0.0.0');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('не loopback');
  });

  it('has a row menu that follows the state; delete asks first', async () => {
    const core = installFakeCore();
    core.setTunnels([tunnel('local')]);
    render(<TunnelsPanel />);
    const row = await screen.findByRole('listitem', { name: 'pg' });
    fireEvent.contextMenu(row);
    await waitFor(() =>
      expect(menuLabels()).toEqual(['Запустить', '---', 'Изменить…', '---', 'Удалить']),
    );
    chooseMenuItem('Запустить');
    await waitFor(() => expect(core.calls.some((c) => c.cmd === 'tunnel_start')).toBe(true));

    useTunnels.getState().applyStatus({
      id: 't1',
      state: 'running',
      listening: '127.0.0.1:15432',
      error: null,
      revision: 3,
      stats: { active: 0, total: 0, bytesOut: 0, bytesIn: 0, failed: 0 },
    });
    resetMenus();
    fireEvent.contextMenu(row);
    // Editing a running tunnel is not offered (its button is disabled too).
    await waitFor(() => expect(menuLabels()).toEqual(['Остановить', '---', 'Удалить']));

    const asked: string[] = [];
    setConfirmHandlerForTesting((req) => {
      asked.push(req.title);
      return true;
    });
    chooseMenuItem('Удалить');
    await waitFor(() =>
      expect(core.calls.find((c) => c.cmd === 'tunnel_delete')?.args).toEqual({ id: 't1' }),
    );
    expect(asked).toEqual(['Удалить туннель «pg»?']);
  });
});
