import { mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EMPTY } from '../features/workspace/layout';
import { useLayout } from '../stores/layout';
import { useUi } from '../stores/ui';
import { resetActionEcho, runActionFrom } from './actions';
import { menuShape, settleNativeMenu, startNativeMenu, toAccelerator } from './menu';
import { buildMenuModel, IDLE_CONTEXT } from './menuModel';
import { setOsForTesting } from './platform';
import { actionById, setCustomBindings } from './shortcuts';
import { resetWindowsForTesting, useMainWindows } from './windows';

/** What the fake `@tauri-apps/api/menu` made, in order. */
interface Made {
  kind: 'item' | 'check' | 'submenu' | 'menu';
  opts: Record<string, unknown>;
  setEnabled: ReturnType<typeof vi.fn>;
  setChecked: ReturnType<typeof vi.fn>;
  setAsAppMenu: ReturnType<typeof vi.fn>;
  setAsWindowsMenuForNSApp: ReturnType<typeof vi.fn>;
  setAsHelpMenuForNSApp: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
}

const made = vi.hoisted(() => [] as Made[]);

vi.mock('@tauri-apps/api/menu', () => {
  const record = (kind: Made['kind'], opts: Record<string, unknown>): Made => {
    const m: Made = {
      kind,
      opts,
      setEnabled: vi.fn(async () => {}),
      setChecked: vi.fn(async () => {}),
      setAsAppMenu: vi.fn(async () => null),
      setAsWindowsMenuForNSApp: vi.fn(async () => {}),
      setAsHelpMenuForNSApp: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    made.push(m);
    return m;
  };
  const factory = (kind: Made['kind']) => ({
    new: async (opts: Record<string, unknown> = {}) => record(kind, opts),
  });
  return {
    MenuItem: factory('item'),
    CheckMenuItem: factory('check'),
    Submenu: factory('submenu'),
    Menu: factory('menu'),
  };
});

vi.mock('../features/terminal/registry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../features/terminal/registry')>()),
  // Terminal s1 has a selection; nothing else exists.
  getTerm: (sid: string) => (sid === 's1' ? { term: { hasSelection: () => true } } : undefined),
}));

const menus = () => made.filter((m) => m.kind === 'menu');
const lastMenu = () => menus().at(-1)!;

/** The children of a made submenu/menu: made items or plain option objects. */
type Child = Made | Record<string, unknown>;
const childrenOf = (m: Made) => (m.opts.items ?? []) as Child[];
const isMade = (c: Child): c is Made => 'kind' in c && 'opts' in c;
const textOf = (c: Child) => String(isMade(c) ? c.opts.text : (c.text ?? '---'));

function find(path: string[]): Made {
  let items = childrenOf(lastMenu());
  let found: Child | undefined;
  for (const label of path) {
    found = items.find((c) => textOf(c) === label);
    if (!found) throw new Error(`no «${label}» in [${items.map(textOf).join(', ')}]`);
    items = isMade(found) ? childrenOf(found) : [];
  }
  if (!found || !isMade(found)) throw new Error(`«${path.join(' › ')}» is not ours`);
  return found;
}

function shell() {
  mockIPC((cmd) => {
    if (cmd === 'app_info') return { name: 'Jafari Terminal', version: '9.8.7' };
    return null;
  });
}

beforeEach(() => {
  made.length = 0;
  resetActionEcho();
  resetWindowsForTesting();
  useLayout.setState({ layout: EMPTY });
  useUi.setState({ view: 'terminals', renameRequest: 0 });
});
afterEach(() => {
  setOsForTesting(null);
  setCustomBindings({});
});

describe('accelerators', () => {
  it('turns stored chords into Tauri accelerators', () => {
    expect(toAccelerator('Meta+T')).toBe('Cmd+KeyT');
    expect(toAccelerator('Shift+Meta+P')).toBe('Shift+Cmd+KeyP');
    expect(toAccelerator('Alt+Meta+1')).toBe('Alt+Cmd+Digit1');
    expect(toAccelerator('Shift+Meta+BracketRight')).toBe('Shift+Cmd+BracketRight');
    expect(toAccelerator('Meta+Comma')).toBe('Cmd+Comma');
    expect(toAccelerator('Meta+Equal')).toBe('Cmd+Equal');
    expect(toAccelerator('Meta+Minus')).toBe('Cmd+Minus');
    expect(toAccelerator('Ctrl+Meta+F')).toBe('Ctrl+Cmd+KeyF');
    expect(toAccelerator('Alt+Meta+Left')).toBe('Alt+Cmd+ArrowLeft');
    expect(toAccelerator('Ctrl+Shift+Tab')).toBe('Ctrl+Shift+Tab');
    expect(toAccelerator('Ctrl+Shift+PageDown')).toBe('Ctrl+Shift+PageDown');
    expect(toAccelerator('F11')).toBe('F11');
    expect(toAccelerator('Ctrl+Shift+Slash')).toBe('Ctrl+Shift+Slash');
    // Modifier order is fixed whatever came in.
    expect(toAccelerator('Meta+Shift+Alt+Ctrl+K')).toBe('Ctrl+Alt+Shift+Cmd+KeyK');
  });

  it('gives no accelerator for what it cannot express', () => {
    expect(toAccelerator('Hyper+K')).toBeNull();
    expect(toAccelerator('Ctrl+Shift+F13')).toBeNull();
    expect(toAccelerator('Ctrl+Shift+')).toBeNull();
    expect(toAccelerator('')).toBeNull();
  });
});

describe('macOS menu bar', () => {
  it('is built from the model with our accelerators and set as the app menu', async () => {
    setOsForTesting('macos');
    shell();
    const stop = startNativeMenu();
    await settleNativeMenu();
    expect(menus()).toHaveLength(1);
    expect(lastMenu().setAsAppMenu).toHaveBeenCalledOnce();
    expect(childrenOf(lastMenu()).map(textOf)).toEqual([
      'Jafari Terminal',
      'Файл',
      'Правка',
      'Вид',
      'Сессия',
      'Окно',
      'Справка',
    ]);
    expect(find(['Файл', 'Новый терминал']).opts.accelerator).toBe('Cmd+KeyT');
    expect(find(['Вид', 'Палитра команд']).opts.accelerator).toBe('Shift+Cmd+KeyP');
    expect(find(['Окно', 'Следующая вкладка']).opts.accelerator).toBe('Shift+Cmd+BracketRight');
    // Quit is our item (close question), not the system's.
    const quit = find(['Jafari Terminal', 'Завершить Jafari Terminal']);
    expect(quit.kind).toBe('item');
    expect(quit.opts.accelerator).toBe('Cmd+KeyQ');
    const app = childrenOf(find(['Jafari Terminal']));
    expect(app.some((c) => !isMade(c) && c.item === 'Quit')).toBe(false);
    expect(app[0]).toMatchObject({
      item: { About: { name: 'Jafari Terminal', version: '9.8.7' } },
      text: 'О программе Jafari Terminal',
    });
    // Edit's text commands are the system's.
    expect(childrenOf(find(['Правка'])).slice(0, 2)).toEqual([
      { item: 'Undo', text: 'Отменить' },
      { item: 'Redo', text: 'Повторить' },
    ]);
    expect(find(['Окно']).setAsWindowsMenuForNSApp).toHaveBeenCalled();
    expect(find(['Справка']).setAsHelpMenuForNSApp).toHaveBeenCalled();
    // Unavailable commands are there, greyed out.
    expect(find(['Файл', 'Закрыть панель']).opts.enabled).toBe(false);
    expect(find(['Сессия', 'Запись журнала']).kind).toBe('check');
    stop();
  });

  it('runs the registry action when an item is chosen', async () => {
    setOsForTesting('macos');
    const opened: unknown[] = [];
    mockIPC((cmd, args) => {
      if (cmd === 'app_info') return { name: 'Jafari Terminal', version: '9.8.7' };
      if (cmd === 'app_open_window') opened.push(args);
      return null;
    });
    const stop = startNativeMenu();
    try {
      await settleNativeMenu();
      (find(['Jafari Terminal', 'Настройки…']).opts.action as () => void)();
      await settleNativeMenu();
      // Settings is its own window; the main window stays where it was.
      await vi.waitFor(() => expect(opened).toMatchObject([{ kind: 'settings' }]));
      expect(useUi.getState().view).toBe('terminals');
    } finally {
      stop();
    }
  });

  it('follows rebinding with a new menu and releases the old one', async () => {
    setOsForTesting('macos');
    shell();
    const stop = startNativeMenu();
    await settleNativeMenu();
    const first = lastMenu();
    setCustomBindings({ newTerminal: 'Shift+Meta+N', palette: 'none' });
    await settleNativeMenu();
    expect(menus()).toHaveLength(2);
    expect(lastMenu().setAsAppMenu).toHaveBeenCalledOnce();
    expect(find(['Файл', 'Новый терминал']).opts.accelerator).toBe('Shift+Cmd+KeyN');
    // Unbound: no accelerator at all (macOS items cannot drop one later).
    expect(find(['Вид', 'Палитра команд']).opts).not.toHaveProperty('accelerator');
    expect(first.close).toHaveBeenCalled();
    stop();
  });

  it('enables and disables items in place as the state changes', async () => {
    setOsForTesting('macos');
    shell();
    const stop = startNativeMenu();
    await settleNativeMenu();
    const closePane = find(['Файл', 'Закрыть панель']);
    const logging = find(['Сессия', 'Запись журнала']);
    useLayout.setState({
      layout: {
        tabs: [
          {
            id: 't1',
            kind: 'terminal',
            title: null,
            color: null,
            pinned: false,
            root: { type: 'leaf', paneId: 'p1' },
            activePane: 'p1',
          },
        ],
        activeTab: 't1',
        panes: { p1: { id: 'p1', spec: { type: 'local', shellId: null }, sessionId: 's1' } },
      },
    });
    await settleNativeMenu();
    expect(logging.setEnabled).toHaveBeenLastCalledWith(true);
    expect(menus()).toHaveLength(1);
    expect(closePane.setEnabled).toHaveBeenLastCalledWith(true);
    useUi.setState({ view: 'settings' });
    await settleNativeMenu();
    expect(closePane.setEnabled).toHaveBeenLastCalledWith(false);
    // Choosing a check item flips its mark natively; logging did not start
    // (the warning is shown first), so the mark goes back.
    (logging.opts.action as () => void)();
    await settleNativeMenu();
    expect(logging.setChecked).toHaveBeenLastCalledWith(false);
    stop();
  });

  it('lets Edit → Copy copy a terminal selection', async () => {
    setOsForTesting('macos');
    shell();
    const stop = startNativeMenu();
    await settleNativeMenu();
    const beforeCopy = (session: string) => {
      const host = document.createElement('div');
      host.className = 'nx-term-host';
      host.dataset.session = session;
      const textarea = document.createElement('textarea');
      host.appendChild(textarea);
      document.body.appendChild(host);
      const e = new Event('beforecopy', { bubbles: true, cancelable: true });
      textarea.dispatchEvent(e);
      host.remove();
      return e.defaultPrevented;
    };
    // Cancelled = WebKit enables Copy and sends xterm its `copy` event.
    expect(beforeCopy('s1')).toBe(true);
    expect(beforeCopy('s2')).toBe(false);
    stop();
    expect(beforeCopy('s1')).toBe(false);
  });

  it('is not built on Windows or Linux', async () => {
    for (const os of ['windows', 'linux'] as const) {
      setOsForTesting(os);
      const stop = startNativeMenu();
      await settleNativeMenu();
      stop();
    }
    expect(made).toHaveLength(0);
  });

  it("with several windows, the menu bar is the focused main window's", async () => {
    setOsForTesting('macos');
    shell();
    const stop = startNativeMenu();
    try {
      await settleNativeMenu();
      const mine = lastMenu();
      expect(mine.setAsAppMenu).toHaveBeenCalledOnce();
      // Another main window came to the front and put its menu in.
      useMainWindows.setState({ menuOwner: false });
      await settleNativeMenu();
      // A rebinding builds this window's menu again, but leaves the bar alone.
      setCustomBindings({ newTerminal: 'Shift+Meta+N' });
      await settleNativeMenu();
      const rebuilt = lastMenu();
      expect(rebuilt).not.toBe(mine);
      expect(rebuilt.setAsAppMenu).not.toHaveBeenCalled();
      // An item of ours chosen in that moment does not act here.
      (find(['Вид', 'Терминалы']).opts.action as () => void)();
      useUi.setState({ view: 'servers' });
      (find(['Вид', 'Терминалы']).opts.action as () => void)();
      await settleNativeMenu();
      expect(useUi.getState().view).toBe('servers');
      // Back in front: our current menu goes in, and acts.
      useMainWindows.setState({ menuOwner: true });
      await settleNativeMenu();
      expect(rebuilt.setAsAppMenu).toHaveBeenCalledOnce();
      (find(['Вид', 'Терминалы']).opts.action as () => void)();
      await vi.waitFor(() => expect(useUi.getState().view).toBe('terminals'));
    } finally {
      stop();
    }
  });

  it('builds again only when labels or accelerators change', () => {
    const busy = { ...IDLE_CONTEXT, tabs: 2, session: true };
    const a = menuShape(buildMenuModel('macos', {}, IDLE_CONTEXT));
    expect(menuShape(buildMenuModel('macos', {}, busy))).toBe(a);
    expect(menuShape(buildMenuModel('macos', {}, { ...busy, logging: true }))).toBe(a);
    expect(menuShape(buildMenuModel('macos', { search: 'Shift+Meta+F' }, busy))).not.toBe(a);
  });
});

describe('one key press, one action', () => {
  it('drops a menu echo of a key press, not a second key press', async () => {
    const rename = actionById('renameTab')!;
    await runActionFrom('keyboard', rename);
    await runActionFrom('menu', rename);
    expect(useUi.getState().renameRequest).toBe(1);
    await runActionFrom('keyboard', rename);
    expect(useUi.getState().renameRequest).toBe(2);
    resetActionEcho();
    await runActionFrom('menu', rename);
    await runActionFrom('keyboard', rename);
    expect(useUi.getState().renameRequest).toBe(3);
  });
});
