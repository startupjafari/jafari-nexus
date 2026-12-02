import { afterEach, describe, expect, it } from 'vitest';

import {
  actionEntries,
  buildMenuModel,
  IDLE_CONTEXT,
  isAvailable,
  type MenuContext,
  type MenuEntry,
  type SubmenuEntry,
} from './menuModel';
import { setOsForTesting } from './platform';
import { ACTIONS, chordsOf } from './shortcuts';

const BUSY: MenuContext = { view: 'terminals', tabs: 3, session: true, logging: false };

/** `Label` for items, `Label ▸` for submenus, `---` for separators, `[role]` for system items. */
function outline(entries: readonly MenuEntry[]): string[] {
  return entries.map((e) =>
    e.type === 'separator'
      ? '---'
      : e.type === 'submenu'
        ? `${e.label} ▸`
        : e.type === 'role'
          ? `[${e.role}] ${e.label}`
          : e.label,
  );
}

function submenu(entries: readonly MenuEntry[], id: string): SubmenuEntry {
  const found = entries.find((e): e is SubmenuEntry => e.type === 'submenu' && e.id === id);
  if (!found) throw new Error(`no submenu ${id}`);
  return found;
}

function item(entries: readonly MenuEntry[], id: string) {
  const found = actionEntries(entries).find((e) => e.id === id);
  if (!found) throw new Error(`no item ${id}`);
  return found;
}

afterEach(() => setOsForTesting(null));

describe('menu model', () => {
  it('macOS: the HIG menu bar order with the standard app menu', () => {
    const m = buildMenuModel('macos', {}, BUSY);
    expect(outline(m)).toEqual([
      'Jafari Terminal ▸',
      'Файл ▸',
      'Правка ▸',
      'Вид ▸',
      'Сессия ▸',
      'Окно ▸',
      'Справка ▸',
    ]);
    expect(outline(submenu(m, 'app').items)).toEqual([
      '[about] О программе Jafari Terminal',
      '---',
      'Настройки…',
      '---',
      '[services] Службы',
      '---',
      '[hide] Скрыть Jafari Terminal',
      '[hideOthers] Скрыть остальные',
      '[showAll] Показать все',
      '---',
      'Завершить Jafari Terminal',
    ]);
    // Quit is ours (close question), with ⌘Q; Settings… has ⌘,.
    expect(item(m, 'quit')).toMatchObject({ type: 'action', chord: 'Meta+Q' });
    expect(item(m, 'settings').chord).toBe('Meta+Comma');
    // Text editing is the system's own (text fields keep working).
    expect(outline(submenu(m, 'edit').items)).toEqual([
      '[undo] Отменить',
      '[redo] Повторить',
      '---',
      '[cut] Вырезать',
      '[copy] Копировать',
      '[paste] Вставить',
      '[selectAll] Выделить всё',
      '---',
      'Найти…',
    ]);
    const win = submenu(m, 'window');
    expect(win.nsRole).toBe('window');
    expect(outline(win.items)).toEqual([
      '[minimize] Свернуть',
      '[zoom] Изменить масштаб',
      '---',
      'Следующая вкладка',
      'Предыдущая вкладка',
      'Перейти на вкладку ▸',
      '---',
      '[bringAllToFront] Все окна — на передний план',
    ]);
    expect(submenu(m, 'help').nsRole).toBe('help');
    expect(outline(submenu(m, 'help').items)).toEqual(['Сочетания клавиш', 'Диагностика…']);
  });

  it('Windows/Linux: the same menus, then Настройки and Выход; no system items', () => {
    for (const os of ['windows', 'linux'] as const) {
      const m = buildMenuModel(os, {}, BUSY);
      expect(outline(m)).toEqual([
        'Файл ▸',
        'Правка ▸',
        'Вид ▸',
        'Сессия ▸',
        'Окно ▸',
        'Справка ▸',
        '---',
        'Настройки',
        'Выход',
      ]);
      const roles = JSON.stringify(m).includes('"type":"role"');
      expect(roles, os).toBe(false);
      expect(outline(submenu(m, 'edit').items)).toEqual([
        'Копировать',
        'Вставить',
        '---',
        'Найти…',
      ]);
      expect(outline(submenu(m, 'help').items)).toEqual([
        'Сочетания клавиш',
        'Диагностика…',
        '---',
        'О программе',
      ]);
      expect(item(m, 'settings').chord).toBe('Ctrl+Comma');
    }
    // Quit: GNOME's Ctrl+Shift+Q; on Windows the system's Alt+F4 is shown.
    expect(item(buildMenuModel('linux', {}, BUSY), 'quit')).toMatchObject({
      chord: 'Ctrl+Shift+Q',
    });
    expect(item(buildMenuModel('windows', {}, BUSY), 'quit')).toMatchObject({
      chord: null,
      systemChord: 'Alt+F4',
    });
  });

  it('File, View and Session hold the commands of the toolbar and palette', () => {
    const m = buildMenuModel('linux', {}, BUSY);
    expect(outline(submenu(m, 'file').items)).toEqual([
      'Новое окно',
      'Новый терминал',
      'Подключиться…',
      'Создать ▸',
      '---',
      'Сохранить workspace…',
      'Открыть workspace…',
      '---',
      'Закрыть панель',
      'Закрыть окно',
    ]);
    expect(outline(submenu(m, 'view').items)).toEqual([
      'Палитра команд',
      '---',
      'Скрыть/показать боковую панель',
      'Скрыть/показать инспектор',
      'Панель сниппетов',
      'Строка состояния',
      '---',
      'Терминалы',
      'Серверы',
      'Туннели',
      'История подключений',
      '---',
      'Разделить вправо',
      'Разделить вниз',
      '---',
      'Увеличить шрифт',
      'Уменьшить шрифт',
      'Сбросить шрифт',
      '---',
      'На весь экран',
    ]);
    expect(outline(submenu(m, 'session').items)).toEqual([
      'Переименовать вкладку',
      'Сниппеты…',
      'Broadcast…',
      'Запись журнала',
    ]);
    // macOS: full screen is the system's item.
    const mac = buildMenuModel('macos', {}, BUSY);
    expect(outline(submenu(mac, 'view').items).at(-1)).toBe('[fullscreen] На весь экран');
  });

  it('every registry command is in the menu, apart from pane/tab movement keys', () => {
    const keyboardOnly = /^(focusPane|resizePane|moveTab)\./;
    // macOS covers these with system items.
    const asRole: Record<string, string> = {
      copy: 'copy',
      paste: 'paste',
      minimize: 'minimize',
      toggleFullscreen: 'fullscreen',
      about: 'about',
    };
    for (const os of ['macos', 'windows', 'linux'] as const) {
      const m = buildMenuModel(os, {}, BUSY);
      const ids = new Set(actionEntries(m).map((e) => e.id));
      const json = JSON.stringify(m);
      for (const a of ACTIONS) {
        if (keyboardOnly.test(a.id) || ids.has(a.id)) continue;
        expect(os === 'macos' && json.includes(`"role":"${asRole[a.id]}"`), `${os}: ${a.id}`).toBe(
          true,
        );
      }
    }
  });

  it('shows the chords in force, the same ones the palette shows', () => {
    const overrides = { newTerminal: 'Ctrl+Alt+N', palette: 'none' };
    const linux = buildMenuModel('linux', overrides, BUSY);
    expect(item(linux, 'newTerminal').chord).toBe('Ctrl+Alt+N');
    expect(item(linux, 'palette').chord).toBeNull();
    for (const e of actionEntries(linux)) {
      const a = ACTIONS.find((x) => x.id === e.id)!;
      expect(e.chord, e.id).toBe(chordsOf(a, overrides, 'linux')[0] ?? null);
    }
    // macOS: ⌘ bindings, ⌘ defaults.
    const mac = buildMenuModel('macos', { newTerminal: 'Meta+N' }, BUSY);
    expect(item(mac, 'newTerminal').chord).toBe('Meta+N');
    expect(item(mac, 'nextTab').chord).toBe('Shift+Meta+BracketRight');
  });

  it('does not depend on the OS the tests run on', () => {
    setOsForTesting('linux');
    const a = JSON.stringify(buildMenuModel('macos', {}, BUSY));
    setOsForTesting('macos');
    expect(JSON.stringify(buildMenuModel('macos', {}, BUSY))).toBe(a);
  });

  it('disables what cannot run now instead of hiding it', () => {
    const idle = buildMenuModel('linux', {}, IDLE_CONTEXT);
    for (const id of ['closePane', 'split.right', 'renameTab', 'saveWorkspace', 'search', 'copy'])
      expect(item(idle, id).enabled, id).toBe(false);
    for (const id of ['newTerminal', 'connect', 'palette', 'settings', 'quit', 'history'])
      expect(item(idle, id).enabled, id).toBe(true);
    const busy = buildMenuModel('linux', {}, BUSY);
    expect(item(busy, 'closePane').enabled).toBe(true);
    expect(item(busy, 'gotoTab.3').enabled).toBe(true);
    expect(item(busy, 'gotoTab.4').enabled).toBe(false);
    // Pane commands act on the visible terminals.
    expect(isAvailable('split.down', { ...BUSY, view: 'settings' })).toBe(false);
    expect(isAvailable('nextTab', { ...BUSY, tabs: 1 })).toBe(false);
  });

  it('marks session logging as an on/off item', () => {
    const on = buildMenuModel('macos', {}, { ...BUSY, logging: true });
    expect(item(on, 'toggleLogging')).toMatchObject({ checked: true, enabled: true });
    const none = buildMenuModel('macos', {}, IDLE_CONTEXT);
    expect(item(none, 'toggleLogging')).toMatchObject({ checked: false, enabled: false });
  });

  it('shows the snippets pane as an on/off item in the View menu', () => {
    for (const os of ['macos', 'windows', 'linux'] as const) {
      const view = submenu(buildMenuModel(os, {}, { ...BUSY, snippetsPane: true }), 'view');
      expect(
        actionEntries(view.items).find((e) => e.id === 'toggleSnippetsPane'),
        os,
      ).toMatchObject({ label: 'Панель сниппетов', checked: true, enabled: true });
    }
    const hidden = buildMenuModel('linux', {}, IDLE_CONTEXT);
    expect(item(hidden, 'toggleSnippetsPane')).toMatchObject({
      checked: false,
      enabled: true,
      chord: 'Ctrl+Shift+Y',
    });
    expect(item(buildMenuModel('macos', {}, BUSY), 'toggleSnippetsPane').chord).toBe('Ctrl+Meta+L');
  });

  it('opens Diagnostics from Справка and Settings from the app menu / the root', () => {
    for (const os of ['macos', 'windows', 'linux'] as const) {
      const m = buildMenuModel(os, {}, IDLE_CONTEXT);
      const help = actionEntries(submenu(m, 'help').items);
      expect(
        help.find((e) => e.id === 'diagnostics'),
        os,
      ).toMatchObject({
        label: 'Диагностика…',
        enabled: true,
        chord: null,
      });
      // Not a main-window section any more.
      expect(
        actionEntries(submenu(m, 'view').items).map((e) => e.id),
        os,
      ).not.toContain('diagnostics');
      expect(item(m, 'settings').enabled, os).toBe(true);
    }
  });

  it('shows the status bar as an on/off item in the View menu', () => {
    for (const os of ['macos', 'windows', 'linux'] as const) {
      const shown = buildMenuModel(os, {}, { ...BUSY, statusBar: true });
      expect(
        actionEntries(submenu(shown, 'view').items).find((e) => e.id === 'toggleStatusBar'),
        os,
      ).toMatchObject({ label: 'Строка состояния', checked: true, enabled: true });
    }
    expect(item(buildMenuModel('linux', {}, IDLE_CONTEXT), 'toggleStatusBar')).toMatchObject({
      checked: false,
      chord: null,
    });
  });

  it('is plain data', () => {
    for (const os of ['macos', 'windows', 'linux'] as const) {
      const m = buildMenuModel(os, { closePane: 'Ctrl+Alt+W' }, BUSY);
      expect(JSON.parse(JSON.stringify(m))).toEqual(m);
    }
  });
});
