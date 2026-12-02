import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TunnelProfile, TunnelStatus } from '@jafari-terminal/shared-types';

import { setConfirmHandlerForTesting } from '../../app/confirm';
import { useProfiles } from '../../stores/profiles';
import { useTunnels } from '../../stores/tunnels';
import { useUi } from '../../stores/ui';
import { installFakeCore } from '../../test/fakeCore';
import { chooseMenuItem, menuLabels, resetMenus } from '../../test/nativeMenu';
import { tunnel as makeTunnel } from '../sidebar/fixtures';
import { ConnectionEditors, useEditors } from './editors';
import { TunnelsView, describeTunnel } from './TunnelsView';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));

const tunnel = (kind: TunnelProfile['kind']) => makeTunnel({ id: 't1', name: 'pg', kind });

const running = (stats: Partial<TunnelStatus['stats']> = {}): TunnelStatus => ({
  id: 't1',
  state: 'running',
  listening: '127.0.0.1:15432',
  error: null,
  revision: 3,
  stats: { active: 0, total: 0, bytesOut: 0, bytesIn: 0, failed: 0, ...stats },
});

function renderView() {
  render(
    <>
      <TunnelsView />
      <ConnectionEditors />
    </>,
  );
}

const rowOf = async (name: string) =>
  (
    await within(await screen.findByRole('grid', { name: 'Туннели' })).findByText(name)
  ).closest<HTMLElement>('[role="row"]')!;

describe('tunnels view', () => {
  beforeEach(() => {
    localStorage.clear();
    useTunnels.setState({ tunnels: [], statuses: {} });
    useProfiles.setState({ profiles: [{ id: 'p1', name: 'bastion' } as never] });
    useUi.setState({ selectedTunnel: null });
    useEditors.setState({ tunnel: null });
    resetMenus();
  });
  afterEach(() => setConfirmHandlerForTesting(null));

  it('describes each kind in plain words', () => {
    expect(describeTunnel(tunnel('local'))).toBe('127.0.0.1:15432 → db:5432 (через сервер)');
    expect(describeTunnel(tunnel('remote'))).toContain('на этом компьютере');
    expect(describeTunnel(tunnel('dynamic'))).toBe('SOCKS5 на 127.0.0.1:15432');
  });

  it('starts the selected tunnel; shows state, listening address and counters', async () => {
    const core = installFakeCore();
    core.setTunnels([tunnel('local')]);
    renderView();
    const row = await rowOf('pg');
    expect(row).toHaveTextContent('bastion');
    expect(row).toHaveTextContent('остановлен');
    fireEvent.mouseDown(row);
    fireEvent.click(row);
    expect(useUi.getState().selectedTunnel).toBe('t1');
    const details = screen.getByRole('region', { name: 'Туннель «pg»' });
    await userEvent.setup().click(within(details).getByRole('button', { name: 'Запустить' }));
    expect(core.calls.find((c) => c.cmd === 'tunnel_start')?.args).toEqual({
      id: 't1',
      credentials: null,
    });
    act(() =>
      useTunnels
        .getState()
        .applyStatus(running({ active: 1, total: 4, bytesOut: 2048, bytesIn: 4096 })),
    );
    await waitFor(() => expect(within(details).getByRole('status')).toHaveTextContent('работает'));
    expect(details).toHaveTextContent('4 всего');
    expect(row).toHaveTextContent('127.0.0.1:15432');
    expect(within(details).getByRole('button', { name: 'Остановить' })).toBeInTheDocument();
    expect(within(details).getByRole('button', { name: 'Изменить…' })).toBeDisabled();
  });

  it('selects the tunnel picked in the sidebar; Enter starts it', async () => {
    const core = installFakeCore();
    core.setTunnels([tunnel('local')]);
    useUi.setState({ selectedTunnel: 't1' });
    renderView();
    const row = await rowOf('pg');
    expect(row).toHaveAttribute('aria-selected', 'true');
    const grid = screen.getByRole('grid', { name: 'Туннели' });
    act(() => grid.focus());
    fireEvent.keyDown(grid, { key: 'Enter' });
    await waitFor(() => expect(core.calls.some((c) => c.cmd === 'tunnel_start')).toBe(true));
  });

  it('warns when the listener is not on loopback', async () => {
    installFakeCore();
    renderView();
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
    renderView();
    const row = await rowOf('pg');
    fireEvent.contextMenu(row);
    await waitFor(() =>
      expect(menuLabels()).toEqual(['Запустить', '---', 'Изменить…', '---', 'Удалить']),
    );
    chooseMenuItem('Запустить');
    await waitFor(() => expect(core.calls.some((c) => c.cmd === 'tunnel_start')).toBe(true));

    act(() => useTunnels.getState().applyStatus(running()));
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
