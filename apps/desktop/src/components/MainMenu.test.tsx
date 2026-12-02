import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resetActionEcho } from '../app/actions';
import { setOsForTesting } from '../app/platform';
import { setCustomBindings } from '../app/shortcuts';
import { EMPTY } from '../features/workspace/layout';
import { AppShell } from '../layouts/AppShell';
import { useLayout } from '../stores/layout';
import { useUi } from '../stores/ui';
import { MainMenu } from './MainMenu';

/** Opens «≡» and returns the root menu. */
async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Главное меню' }));
  return screen.findByRole('menu', { name: 'Главное меню' });
}

/** Opens a submenu from its trigger (keyboard, as Radix expects in jsdom). */
async function openSub(user: ReturnType<typeof userEvent.setup>, root: HTMLElement, label: string) {
  const trigger = within(root).getByRole('menuitem', { name: label });
  act(() => trigger.focus());
  await user.keyboard('{ArrowRight}');
  await waitFor(() => expect(screen.getAllByRole('menu')).toHaveLength(2));
  return screen.getAllByRole('menu')[1]!;
}

/** Items of one menu level (plain and check items), in order. */
const rows = (menu: HTMLElement) => [
  ...menu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]'),
];

const row = (menu: HTMLElement, label: string) => {
  const found = rows(menu).find((el) => el.textContent?.startsWith(label));
  if (!found) throw new Error(`no «${label}» in [${rows(menu).map((el) => el.textContent)}]`);
  return found;
};

describe('main menu («≡»)', () => {
  beforeEach(() => {
    resetActionEcho();
    useLayout.setState({ layout: EMPTY });
    useUi.setState({ view: 'terminals', palette: false });
  });
  afterEach(() => {
    setOsForTesting(null);
    setCustomBindings({});
  });

  it('lists the menu bar groups, then Settings and Quit with their chords', async () => {
    setOsForTesting('linux');
    const user = userEvent.setup();
    render(<MainMenu />);
    const root = await openMenu(user);
    const labels = rows(root).map((el) => el.textContent);
    expect(labels).toEqual([
      'Файл',
      'Правка',
      'Вид',
      'Сессия',
      'Окно',
      'Справка',
      'НастройкиCtrl+,',
      'ВыходCtrl+Shift+Q',
    ]);
    expect(within(root).getAllByRole('separator')).toHaveLength(1);
  });

  it('shows Alt+F4 for Quit on Windows', async () => {
    setOsForTesting('windows');
    const user = userEvent.setup();
    render(<MainMenu />);
    const root = await openMenu(user);
    expect(row(root, 'Выход')).toHaveTextContent('Alt+F4');
  });

  it('shows chords in submenus and greys out what cannot run', async () => {
    setOsForTesting('linux');
    const user = userEvent.setup();
    render(<MainMenu />);
    const root = await openMenu(user);
    const file = await openSub(user, root, 'Файл');
    expect(row(file, 'Новый терминал')).toHaveTextContent('Ctrl+Shift+T');
    expect(row(file, 'Новый терминал')).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+T');
    // No tabs yet: nothing to close.
    expect(row(file, 'Закрыть панель')).toHaveAttribute('data-disabled');
    expect(row(file, 'Новый терминал')).not.toHaveAttribute('data-disabled');
  });

  it('follows rebinding', async () => {
    setOsForTesting('linux');
    setCustomBindings({ settings: 'Ctrl+Alt+S', quit: 'none' });
    const user = userEvent.setup();
    render(<MainMenu />);
    const root = await openMenu(user);
    expect(row(root, 'Настройки')).toHaveTextContent('Ctrl+Alt+S');
    expect(row(root, 'Выход').textContent).toBe('Выход');
  });

  it('runs the chosen command once the menu has closed', async () => {
    setOsForTesting('linux');
    const user = userEvent.setup();
    render(<MainMenu />);
    const root = await openMenu(user);
    await user.click(row(await openSub(user, root, 'Вид'), 'Серверы'));
    await waitFor(() => expect(useUi.getState().view).toBe('servers'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    const again = await openMenu(user);
    const view = await openSub(user, again, 'Вид');
    await user.click(row(view, 'Палитра команд'));
    await waitFor(() => expect(useUi.getState().palette).toBe(true));
  });
});

describe('«≡» in the sidebar', () => {
  afterEach(() => setOsForTesting(null));

  it('is there on Windows and Linux, not on macOS (it has the menu bar)', () => {
    setOsForTesting('linux');
    const { unmount } = render(<AppShell>x</AppShell>);
    expect(screen.getByRole('button', { name: 'Главное меню' })).toBeInTheDocument();
    unmount();
    setOsForTesting('macos');
    render(<AppShell>x</AppShell>);
    expect(screen.queryByRole('button', { name: 'Главное меню' })).not.toBeInTheDocument();
  });
});
