import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useHistory } from '../features/connections/history';
import { useGroups } from '../stores/groups';
import { useProfiles } from '../stores/profiles';
import { useTunnels } from '../stores/tunnels';
import { useUi } from '../stores/ui';
import { AppShell, NARROW_QUERY } from './AppShell';

vi.mock('@tauri-apps/api/menu', () => import('../test/nativeMenu'));

/** `matchMedia` answering the narrow-window query; `resize` flips it. */
function windowWidth(narrow: boolean) {
  const listeners = new Set<() => void>();
  const mq = {
    get matches() {
      return narrow;
    },
    media: NARROW_QUERY,
    addEventListener: (_: string, f: () => void) => listeners.add(f),
    removeEventListener: (_: string, f: () => void) => listeners.delete(f),
  };
  const spy = vi.spyOn(window, 'matchMedia').mockImplementation(() => mq as never);
  return {
    resize(next: boolean) {
      narrow = next;
      act(() => listeners.forEach((f) => f()));
    },
    restore: () => spy.mockRestore(),
  };
}

describe('AppShell', () => {
  beforeEach(() => {
    localStorage.clear();
    mockIPC(() => []);
    useProfiles.setState({ profiles: [], loaded: true });
    useGroups.setState({ groups: [], loaded: true });
    useTunnels.setState({ tunnels: [], statuses: {} });
    useHistory.setState({ rows: [], loadedAt: 0 });
    useUi.setState({
      view: 'terminals',
      sidebarHidden: false,
      narrow: false,
      sidebarOverlay: false,
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows the sidebar, resizable and remembered, and folds it to a rail', () => {
    render(
      <AppShell>
        <p>Содержимое</p>
      </AppShell>,
    );
    const sidebar = screen.getByRole('complementary', { name: 'Боковая панель' });
    expect(within(sidebar).getByRole('tree', { name: 'Серверы и туннели' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('searchbox')).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveTextContent('Содержимое');

    const edge = within(sidebar).getByRole('separator', { name: 'Ширина боковой панели' });
    expect(edge).toHaveAttribute('aria-valuenow', '240');
    fireEvent.keyDown(edge, { key: 'ArrowRight' });
    expect(sidebar).toHaveStyle({ width: '256px' });
    expect(localStorage.getItem('nexus.sidebar.width')).toBe('256');
    fireEvent.keyDown(edge, { key: 'Home' });
    expect(edge).toHaveAttribute('aria-valuenow', '200');

    fireEvent.click(within(sidebar).getByRole('button', { name: 'Скрыть боковую панель' }));
    const rail = screen.getByRole('navigation', { name: 'Разделы' });
    expect(
      within(rail)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(expect.arrayContaining(['Терминалы', 'Все серверы', 'Туннели', 'История']));
    expect(within(rail).getByRole('button', { name: 'Терминалы' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    fireEvent.click(within(rail).getByRole('button', { name: 'Туннели' }));
    expect(useUi.getState().view).toBe('tunnels');
    fireEvent.click(within(rail).getByRole('button', { name: 'Показать боковую панель' }));
    expect(screen.getByRole('tree')).toBeInTheDocument();
  });

  it('folds to a rail on a narrow window; the rail opens the sidebar over the content', () => {
    const width = windowWidth(true);
    render(
      <AppShell>
        <p>Содержимое</p>
      </AppShell>,
    );
    expect(screen.queryByRole('tree')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Показать боковую панель' }));
    const over = screen
      .getAllByRole('complementary', { name: 'Боковая панель' })
      .find((el) => within(el).queryByRole('tree'))!;
    // The filter takes the focus; Esc closes the sidebar again.
    expect(within(over).getByRole('searchbox')).toHaveFocus();
    fireEvent.keyDown(within(over).getByRole('searchbox'), { key: 'Escape' });
    expect(screen.queryByRole('tree')).toBeNull();

    // Opening a place closes it too.
    act(() => useUi.getState().toggleSidebar());
    fireEvent.click(
      within(screen.getByRole('tree')).getByRole('treeitem', { name: 'Все серверы' }),
    );
    expect(useUi.getState()).toMatchObject({ view: 'servers', sidebarOverlay: false });

    // Wide again: the sidebar is back in place.
    width.resize(false);
    expect(screen.getByRole('tree')).toBeInTheDocument();
    width.restore();
  });
});
