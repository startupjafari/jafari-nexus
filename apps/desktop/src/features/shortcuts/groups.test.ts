import { describe, expect, it } from 'vitest';

import {
  commandGroups,
  filterGroups,
  fixedGroups,
  OTHER_GROUP,
  type ShortcutGroup,
} from './groups';

const titles = (groups: ShortcutGroup[]) => groups.map((g) => g.title);
const ids = (groups: ShortcutGroup[], title: string) =>
  groups.find((g) => g.title === title)?.rows.map((r) => r.id);
const keysOf = (groups: ShortcutGroup[], id: string) =>
  groups.flatMap((g) => g.rows).find((r) => r.id === id)?.keys;

describe('shortcuts window: groups', () => {
  it('groups bound commands like the menu, the rest under «Прочее»', () => {
    const groups = commandGroups('linux', {});
    expect(titles(groups)).toEqual([
      'Файл',
      'Правка',
      'Вид',
      'Сессия',
      'Окно',
      'Справка',
      OTHER_GROUP,
    ]);
    // Unbound commands (Создать → Сервер…, Открыть workspace…) are left out.
    expect(ids(groups, 'Файл')).toEqual([
      'newWindow',
      'newTerminal',
      'connect',
      'openSftp',
      'saveWorkspace',
      'closeTab',
      'closePane',
    ]);
    expect(keysOf(groups, 'newTerminal')).toEqual(['Ctrl+Shift+T']);
    // ADR-0020: Ctrl+T (and Ctrl+Shift+O), workspace on Ctrl+Alt+S, Домой on Ctrl+H and Ctrl+1.
    expect(keysOf(groups, 'connect')).toEqual(['Ctrl+T', 'Ctrl+Shift+O']);
    expect(keysOf(groups, 'saveWorkspace')).toEqual(['Ctrl+Alt+S']);
    expect(keysOf(groups, 'home')).toEqual(['Ctrl+H', 'Ctrl+1']);
    expect(keysOf(groups, 'gotoTab.1')).toEqual(['Ctrl+2']);
    // Alternates are shown too.
    expect(keysOf(groups, 'fontZoomIn')).toEqual(['Ctrl+=', 'Ctrl+Shift+=']);
    // Справка → Диагностика… opens its window and has no chord: left out.
    expect(ids(groups, 'Справка')).toEqual(['showShortcuts']);
    expect(keysOf(groups, 'showShortcuts')).toEqual(['Ctrl+Shift+/']);
    expect(ids(groups, OTHER_GROUP)).toEqual([
      'settings',
      'focusFilter',
      'moveTab.left',
      'moveTab.right',
      'focusPane.left',
      'focusPane.right',
      'focusPane.up',
      'focusPane.down',
      'resizePane.left',
      'resizePane.right',
      'resizePane.up',
      'resizePane.down',
      'quit',
    ]);
    expect(keysOf(groups, 'quit')).toEqual(['Ctrl+Shift+Q']);
    // Labels are the registry's, as in Settings → Горячие клавиши.
    expect(groups[0]!.rows[1]!.label).toBe('Новый терминал');
  });

  it('shows the chord the OS handles for an unbound Quit on Windows', () => {
    expect(keysOf(commandGroups('windows', {}), 'quit')).toEqual(['Alt+F4']);
  });

  it('follows macOS: system Edit items, ⌘ chords, no empty Справка', () => {
    const groups = commandGroups('macos', {});
    expect(ids(groups, 'Правка')).toEqual(['copy', 'paste', 'search']);
    expect(keysOf(groups, 'copy')).toEqual(['⌘C']);
    expect(keysOf(groups, 'nextTab')).toEqual(['⇧⌘]', '⌃⇥']);
    expect(titles(groups)).not.toContain('Справка');
    expect(ids(groups, 'Файл')).toContain('closeWindow');
  });

  it('follows custom bindings', () => {
    const groups = commandGroups('linux', {
      newTerminal: 'Ctrl+Alt+N',
      closePane: 'none',
      toggleLogging: 'Ctrl+Shift+H',
      toggleStatusBar: 'Ctrl+Alt+B',
    });
    expect(keysOf(groups, 'newTerminal')).toEqual(['Ctrl+Alt+N']);
    expect(keysOf(groups, 'closePane')).toBeUndefined();
    // Newly bound: under its menu.
    expect(ids(groups, 'Сессия')).toContain('toggleLogging');
    expect(ids(groups, 'Вид')).toContain('toggleStatusBar');
  });

  it('lists the sections under Вид in sidebar order', () => {
    const view = ids(commandGroups('linux', {}), 'Вид') ?? [];
    expect(view.filter((id) => id.startsWith('nav.') || id === 'history')).toEqual([
      'nav.terminals',
      'nav.servers',
      'nav.tunnels',
      'history',
    ]);
    expect(keysOf(commandGroups('linux', {}), 'nav.tunnels')).toEqual(['Ctrl+Shift+3']);
    expect(keysOf(commandGroups('macos', {}), 'history')).toEqual(['⌥⌘4']);
  });

  it('lists the fixed keys per OS', () => {
    const linux = fixedGroups('linux');
    expect(titles(linux)).toEqual(['Полоса вкладок', 'Панель файлов (SFTP)', 'Меню и диалоги']);
    expect(keysOf(linux, 'fixed.files.copy')).toEqual(['F5']);
    expect(keysOf(linux, 'fixed.files.mkdir')).toEqual(['F7']);
    expect(keysOf(linux, 'fixed.files.rename')).toEqual(['F2']);
    expect(keysOf(linux, 'fixed.files.delete')).toEqual(['Del', 'F8']);
    expect(keysOf(linux, 'fixed.files.up')).toEqual(['Backspace']);
    expect(keysOf(linux, 'fixed.tabs.step')).toEqual(['←', '→']);
    expect(keysOf(linux, 'fixed.menu.context')).toEqual(['Shift+F10', 'Menu']);
    expect(keysOf(linux, 'fixed.dialog.default')).toEqual(['Enter']);
    expect(keysOf(linux, 'fixed.dialog.cancel')).toEqual(['Esc']);
    const mac = fixedGroups('macos');
    expect(keysOf(mac, 'fixed.menu.context')).toEqual(['⇧F10']);
    expect(keysOf(mac, 'fixed.dialog.cancel')).toEqual(['⎋', '⌘.']);
  });
});

describe('shortcuts window: search', () => {
  const all = [...commandGroups('linux', {}), ...fixedGroups('linux')];

  it('keeps everything for an empty query', () => {
    expect(filterGroups(all, '  ')).toEqual(all);
  });

  it('finds by label, any case', () => {
    const found = filterGroups(all, 'ТЕРМИНАЛ');
    expect(ids(found, 'Файл')).toEqual(['newTerminal']);
    expect(ids(found, 'Правка')).toEqual(['search']);
  });

  it('finds by chord text, with or without «+»', () => {
    for (const q of ['ctrl+shift+w', 'Ctrl Shift W', 'ctrlshiftw']) {
      const found = filterGroups(all, q);
      expect(titles(found)).toEqual(['Файл']);
      expect(ids(found, 'Файл')).toEqual(['closePane']);
    }
    expect(ids(filterGroups(all, 'F8'), 'Панель файлов (SFTP)')).toEqual(['fixed.files.delete']);
  });

  it('finds by English keyword and keeps a whole group whose title matches', () => {
    expect(filterGroups(all, 'paste').flatMap((g) => g.rows.map((r) => r.id))).toEqual(['paste']);
    const sftp = filterGroups(all, 'sftp');
    // Файл → SFTP к текущему серверу (ADR-0020), then the fixed SFTP panel keys.
    expect(titles(sftp)).toEqual(['Файл', 'Панель файлов (SFTP)']);
    expect(ids(sftp, 'Файл')).toEqual(['openSftp']);
    expect(ids(sftp, 'Панель файлов (SFTP)')).toHaveLength(6);
    // English keywords: «port forwarding» finds the Туннели section.
    expect(ids(filterGroups(all, 'port forwarding'), 'Вид')).toEqual(['nav.tunnels']);
  });

  it('finds ⌘ chords spelled out on macOS', () => {
    const mac = commandGroups('macos', {});
    expect(filterGroups(mac, 'cmd t').flatMap((g) => g.rows.map((r) => r.id))).toEqual([
      'newTerminal',
    ]);
  });

  it('drops groups with nothing left', () => {
    expect(filterGroups(all, 'zzz')).toEqual([]);
  });
});
