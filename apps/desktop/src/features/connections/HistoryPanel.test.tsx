import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setConfirmHandlerForTesting } from '../../app/confirm';
import { useLayout } from '../../stores/layout';
import { useProfiles } from '../../stores/profiles';
import { installFakeCore } from '../../test/fakeCore';
import { chooseMenuItem, menuLabels, resetMenus, shownMenus } from '../../test/nativeMenu';
import { HistoryPanel, formatDuration } from './HistoryPanel';

vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));

const row = (id: string, extra: object) => ({
  id,
  profileId: 'p1',
  profileName: 'prod',
  host: 'h',
  port: 22,
  username: 'u',
  startedAt: 1_700_000_000_000,
  endedAt: 1_700_000_125_000,
  status: 'disconnected',
  errorCode: null,
  ...extra,
});

describe('connection history', () => {
  beforeEach(() => {
    useProfiles.setState({ profiles: [{ id: 'p1', name: 'prod' } as never] });
    resetMenus();
  });
  afterEach(() => setConfirmHandlerForTesting(null));

  it('formats durations', () => {
    expect(formatDuration(5_000)).toBe('5 с');
    expect(formatDuration(125_000)).toBe('2 мин 5 с');
    expect(formatDuration(3_720_000)).toBe('1 ч 2 мин');
  });

  it('shows outcome and duration, reconnects, clears after confirmation', async () => {
    const core = installFakeCore();
    core.setHistory([
      row('a', {}),
      row('b', { status: 'failed', endedAt: 1_700_000_000_000, errorCode: 'ssh.auth_failed' }),
      row('c', { profileId: null }),
    ]);
    render(<HistoryPanel />);
    const table = await screen.findByRole('table', { name: 'История подключений' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('2 мин 5 с');
    expect(rows[1]).toHaveTextContent('Аутентификация не удалась');
    expect(within(rows[2]!).getByRole('button', { name: 'Подключиться' })).toBeDisabled();
    const asked: string[] = [];
    setConfirmHandlerForTesting((req) => {
      asked.push(`${req.title} [${req.action}]`);
      return true;
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Очистить' }));
    expect(await screen.findByText('История пуста')).toBeInTheDocument();
    expect(asked).toEqual(['Очистить историю подключений? [Очистить]']);
    expect(core.calls.some((c) => c.cmd === 'history_clear')).toBe(true);
  });

  it('reconnects from the row menu; a deleted profile has no menu', async () => {
    const original = useLayout.getState().newTab;
    const newTab = vi.fn(async () => {});
    useLayout.setState({ newTab });
    try {
      const core = installFakeCore();
      core.setHistory([row('a', {}), row('c', { profileId: null })]);
      render(<HistoryPanel />);
      const table = await screen.findByRole('table', { name: 'История подключений' });
      const [live, gone] = within(table).getAllByRole('row').slice(1);

      fireEvent.contextMenu(live!);
      await waitFor(() => expect(menuLabels()).toEqual(['Подключиться']));
      chooseMenuItem('Подключиться');
      await waitFor(() => expect(newTab).toHaveBeenCalledWith({ type: 'ssh', profileId: 'p1' }));

      resetMenus();
      fireEvent.contextMenu(gone!);
      await new Promise((r) => setTimeout(r, 0));
      expect(shownMenus).toHaveLength(0);
    } finally {
      useLayout.setState({ newTab: original });
    }
  });
});
