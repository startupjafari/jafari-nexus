import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setOsForTesting } from '../app/platform';
import { useHistory } from '../features/connections/history';
import { TabBar } from '../features/workspace/TabBar';
import { useGroups } from '../stores/groups';
import { useLayout } from '../stores/layout';
import { useProfiles } from '../stores/profiles';
import { useTunnels } from '../stores/tunnels';
import { useUi } from '../stores/ui';
import { AppShell, NARROW_QUERY } from './AppShell';
import { resetWindowChromeForTesting, useWindowChrome } from './windowChrome';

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
    expect(localStorage.getItem('jafari-terminal.sidebar.width')).toBe('256');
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

describe('AppShell with the integrated title bar (ADR-0019)', () => {
  beforeEach(() => {
    localStorage.clear();
    mockIPC(() => []);
    useProfiles.setState({ profiles: [], loaded: true });
    useGroups.setState({ groups: [], loaded: true });
    useTunnels.setState({ tunnels: [], statuses: {} });
    useHistory.setState({ rows: [], loadedAt: 0 });
    useLayout.setState({
      layout: {
        tabs: [
          {
            id: 't1',
            kind: 'terminal',
            title: 'Один',
            color: null,
            pinned: false,
            root: { type: 'leaf', paneId: 'p1' },
            activePane: 'p1',
          },
        ],
        activeTab: 't1',
        panes: { p1: { id: 'p1', spec: { type: 'local', shellId: null }, sessionId: null } },
      },
      starting: {},
    });
    useUi.setState({
      view: 'terminals',
      sidebarHidden: false,
      narrow: false,
      sidebarOverlay: false,
    });
    resetWindowChromeForTesting({ chrome: 'integrated', live: true });
  });
  afterEach(() => {
    setOsForTesting(null);
    resetWindowChromeForTesting();
    vi.restoreAllMocks();
  });

  /** The shell as App renders it: the terminals view heads itself with `<TabBar />`. */
  const shell = () =>
    render(
      <AppShell>
        <TabBar />
        <p>Содержимое</p>
      </AppShell>,
    );
  const titleBar = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-slot="title-bar"]');
  const band = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-slot="sidebar-title-band"]');

  it('macOS beside the sidebar: a band under the traffic lights, the tabs atop the main area', () => {
    setOsForTesting('macos');
    const { container } = shell();
    const sidebar = screen.getByRole('complementary', { name: 'Боковая панель' });
    expect(sidebar.firstElementChild).toBe(band(container));
    expect(band(container)!.style.height).toBe('38px');
    const bar = titleBar(container)!;
    expect(bar.nextElementSibling).toBe(screen.getByRole('main'));
    expect(within(bar).getByRole('tablist')).toBeInTheDocument();
    // One tab row: the view's own one gives way to the title bar.
    expect(screen.getAllByRole('tablist')).toHaveLength(1);
    expect(within(screen.getByRole('main')).queryByRole('tablist')).toBeNull();
  });

  it('above the rail the row runs across the window; Windows buttons at its end', () => {
    setOsForTesting('windows');
    useWindowChrome.setState({ controls: { start: [], end: ['minimize', 'maximize', 'close'] } });
    useUi.setState({ sidebarHidden: true });
    const { container } = shell();
    const bar = titleBar(container)!;
    expect(container.firstElementChild!.firstElementChild).toBe(bar);
    expect(bar.querySelector('[data-slot="title-bar-inset"]')).toBeNull();
    expect(
      within(bar)
        .getAllByRole('button')
        .slice(-3)
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Свернуть', 'Развернуть', 'Закрыть']);
    expect(band(container)).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Разделы' })).toBeInTheDocument();
  });

  it('macOS above the rail: room for the lights at the row’s start', () => {
    setOsForTesting('macos');
    useUi.setState({ sidebarHidden: true });
    const { container } = shell();
    const inset = titleBar(container)!.querySelector<HTMLElement>('[data-slot="title-bar-inset"]')!;
    expect(inset.style.width).toBe('80px');
  });

  it('macOS in full screen: the lights are gone, so is their room', async () => {
    setOsForTesting('macos');
    mockWindows('main');
    mockIPC((cmd) => {
      if (cmd === 'plugin:window|is_fullscreen') return true;
      if (cmd === 'plugin:window|is_maximized') return false;
      if (cmd === 'app_window_chrome') return { chrome: 'integrated', live: false };
      return [];
    });
    const { container } = shell();
    expect(band(container)).not.toBeNull();
    await waitFor(() => expect(band(container)).toBeNull());
    expect(titleBar(container)!.querySelectorAll('[data-tauri-drag-region]')).toHaveLength(0);
  });

  it('Linux: the desktop’s buttons and a 1 px outline around the undecorated window', () => {
    setOsForTesting('linux');
    useWindowChrome.setState({ controls: { start: [], end: ['minimize', 'close'] } });
    const { container } = shell();
    expect(
      within(titleBar(container)!)
        .getByRole('group', { name: 'Кнопки окна' })
        .querySelectorAll('button'),
    ).toHaveLength(2);
    expect(container.querySelector('[data-slot="window-outline"]')).not.toBeNull();
  });

  it('switches live: the system title bar puts the tabs back in the view', () => {
    setOsForTesting('windows');
    const { container } = shell();
    expect(titleBar(container)).not.toBeNull();
    act(() => resetWindowChromeForTesting({ chrome: 'native', live: true }));
    expect(titleBar(container)).toBeNull();
    expect(band(container)).toBeNull();
    // As before ADR-0019: <main> sits next to the sidebar and heads itself with the tabs.
    const main = screen.getByRole('main');
    expect(main.previousElementSibling).toBe(
      screen.getByRole('complementary', { name: 'Боковая панель' }),
    );
    expect(within(main).getByRole('tablist')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-tauri-drag-region]')).toHaveLength(0);
  });
});
