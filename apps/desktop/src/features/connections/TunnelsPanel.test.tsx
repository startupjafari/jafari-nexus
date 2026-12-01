import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TunnelProfile } from '@jafari-nexus/shared-types';

import { useProfiles } from '../../stores/profiles';
import { useTunnels } from '../../stores/tunnels';
import { installFakeCore } from '../../test/fakeCore';
import { TunnelsPanel, describeTunnel } from './TunnelsPanel';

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
  });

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
});
