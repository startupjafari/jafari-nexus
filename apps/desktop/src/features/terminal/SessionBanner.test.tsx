import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { SessionInfo } from '@jafari-terminal/shared-types';

import { installFakeCore } from '../../test/fakeCore';
import { SessionBanner } from './SessionBanner';

function tab(error: SessionInfo['error'], state: SessionInfo['state'] = 'error') {
  return {
    info: {
      id: 's1',
      kind: {
        type: 'ssh',
        profileId: 'p1',
        profileName: 'Web',
        host: 'web',
        port: 22,
        username: 'deploy',
        viaJump: false,
      },
      title: 'Web',
      state,
      exit: null,
      error,
      createdAt: 1,
      revision: 1,
    } as SessionInfo,
  };
}

describe('SessionBanner', () => {
  it('asks to verify an unknown host key and trusts it by token', async () => {
    const core = installFakeCore();
    render(
      <SessionBanner
        session={
          tab({
            code: 'ssh.hostkey_unknown',
            message: 'not trusted',
            details: {
              token: 'tok-1',
              host: 'web',
              port: 22,
              algorithm: 'ssh-ed25519',
              fingerprint: 'SHA256:abc',
              verification: { verdict: 'unknown' },
            },
          }).info
        }
      />,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Неизвестный сервер' });
    expect(within(dialog).getByText('SHA256:abc')).toBeInTheDocument();
    await userEvent
      .setup()
      .click(within(dialog).getByRole('button', { name: 'Доверять и подключиться' }));
    await waitFor(() => expect(core.calls.some((c) => c.cmd === 'session_reconnect')).toBe(true));
    expect(core.calls.find((c) => c.cmd === 'known_host_trust')?.args).toEqual({ token: 'tok-1' });
  });

  it('never offers to continue on a changed key', () => {
    installFakeCore();
    render(
      <SessionBanner
        session={
          tab({
            code: 'ssh.hostkey_changed',
            message: 'changed',
            details: { token: 't', fingerprint: 'SHA256:new' },
          }).info
        }
      />,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('ИЗМЕНИЛСЯ');
    expect(screen.queryByRole('button', { name: /Довер/ })).not.toBeInTheDocument();
  });

  it('prompts for a password and reconnects with it; saving needs a storage', async () => {
    const core = installFakeCore();
    render(
      <SessionBanner
        session={tab({ code: 'ssh.password_required', message: 'need', details: {} }).info}
      />,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Пароль для deploy@web' });
    await waitFor(() => expect(within(dialog).getByRole('checkbox')).toBeDisabled());
    const user = userEvent.setup();
    await user.type(within(dialog).getByLabelText('Пароль'), 'hunter2');
    await user.click(within(dialog).getByRole('button', { name: 'Подключиться' }));
    await waitFor(() =>
      expect(core.calls.find((c) => c.cmd === 'session_reconnect')?.args).toEqual({
        id: 's1',
        credentials: { password: 'hunter2', savePassword: false },
      }),
    );
  });

  it('shows the exit status of a finished session', () => {
    installFakeCore();
    const t = tab(null, 'disconnected');
    t.info.exit = { code: 3, signal: null };
    render(<SessionBanner session={t.info} />);
    expect(screen.getByRole('status')).toHaveTextContent('Сессия завершена (код 3)');
  });
});
