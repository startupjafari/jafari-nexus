import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setConfirmHandlerForTesting } from '../../app/confirm';
import { useLayout } from '../../stores/layout';
import { useProfiles } from '../../stores/profiles';
import { installFakeCore } from '../../test/fakeCore';
import { chooseMenuItem, menuLabels, resetMenus, shownMenus } from '../../test/nativeMenu';
import { useHistory } from './history';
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
    useHistory.setState({ rows: null, loadedAt: 0 });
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
    const table = await screen.findByRole('grid', { name: 'История подключений' });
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
      const table = await screen.findByRole('grid', { name: 'История подключений' });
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

describe('connection history table', () => {
  beforeEach(() => {
    localStorage.clear();
    useHistory.setState({ rows: null, loadedAt: 0 });
    useProfiles.setState({
      profiles: [{ id: 'p1', name: 'prod' } as never, { id: 'p2', name: 'stage' } as never],
    });
    resetMenus();
  });

  it('newest first; columns sort; Enter connects each selected profile once', async () => {
    const original = useLayout.getState().newTab;
    const newTab = vi.fn(async () => {});
    useLayout.setState({ newTab });
    try {
      const core = installFakeCore();
      core.setHistory([
        row('old', { startedAt: 1_000, endedAt: 61_000, profileName: 'prod' }),
        row('new', { startedAt: 9_000, endedAt: 10_000, profileId: 'p2', profileName: 'stage' }),
        row('mid', { startedAt: 5_000, endedAt: 6_000, profileName: 'prod' }),
      ]);
      render(<HistoryPanel />);
      const grid = await screen.findByRole('grid', { name: 'История подключений' });
      const ids = () =>
        within(grid)
          .getAllByRole('row')
          .slice(1)
          .map((r) => r.dataset.rowId);
      expect(ids()).toEqual(['new', 'mid', 'old']);

      // The longest session first, then the reverse.
      const duration = within(screen.getByRole('columnheader', { name: 'Длительность' })).getByRole(
        'button',
      );
      fireEvent.click(duration);
      expect(ids()).toEqual(['old', 'new', 'mid']);
      fireEvent.click(duration);
      expect(ids()).toEqual(['new', 'mid', 'old']);

      act(() => grid.focus());
      fireEvent.keyDown(grid, { key: 'a', ctrlKey: true });
      fireEvent.contextMenu(within(grid).getAllByRole('row')[1]!);
      await waitFor(() => expect(menuLabels()).toEqual(['Подключиться (2)']));
      fireEvent.keyDown(grid, { key: 'Enter' });
      await waitFor(() => expect(newTab).toHaveBeenCalledTimes(2));
      const opened = newTab.mock.calls as unknown as [{ profileId: string }][];
      expect(opened.map(([spec]) => spec.profileId).sort()).toEqual(['p1', 'p2']);
    } finally {
      useLayout.setState({ newTab: original });
    }
  });
});
