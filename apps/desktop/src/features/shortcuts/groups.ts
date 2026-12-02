import {
  actionEntries,
  buildMenuModel,
  IDLE_CONTEXT,
  type MenuEntry,
  type MenuRole,
} from '../../app/menuModel';
import { formatChord, type Os } from '../../app/platform';
import { ACTIONS, chordsOf, type ActionDef } from '../../app/shortcuts';

/** One line of the shortcuts window. */
export interface ShortcutRow {
  /** Registry id, or a fixed key's own id (`fixed.files.copy`). */
  id: string;
  label: string;
  /** Chords as people read them (`Ctrl+Shift+T`, `⇧⌘]`); the first is the main one. */
  keys: string[];
  /** Lower-case texts the search looks in: label, English keywords, chords. */
  terms: string[];
}

export interface ShortcutGroup {
  title: string;
  rows: ShortcutRow[];
}

/** Commands outside the six menus (Settings and Quit at the root, pane focus…). */
export const OTHER_GROUP = 'Прочее';

/** The menus the window is grouped by, in menu order (not macOS's app menu). */
const MENUS = new Set(['file', 'edit', 'view', 'session', 'window', 'help']);

/** macOS system menu items that stand for a registry action (Правка → Копировать). */
const ROLE_ACTION: Partial<Record<MenuRole, string>> = {
  copy: 'copy',
  paste: 'paste',
  minimize: 'minimize',
  fullscreen: 'toggleFullscreen',
};

function menuIds(items: readonly MenuEntry[]): string[] {
  return items.flatMap((e) => {
    if (e.type === 'action') return [e.id];
    if (e.type === 'submenu') return menuIds(e.items);
    if (e.type === 'role') return ROLE_ACTION[e.role] ? [ROLE_ACTION[e.role]!] : [];
    return [];
  });
}

/** macOS chords spelled out, so `cmd shift p` finds ⇧⌘P. */
function spelled(chord: string, os: Os): string {
  if (os !== 'macos') return chord;
  return chord.replace('Meta', 'Cmd').replace('Alt', 'Opt');
}

function row(
  id: string,
  label: string,
  chords: readonly string[],
  os: Os,
  keywords = '',
): ShortcutRow {
  const keys = chords.map((c) => (c === 'ContextMenu' ? 'Menu' : formatChord(c, os)));
  const terms = [label, keywords, ...keys, ...chords.map((c) => spelled(c, os))]
    .filter(Boolean)
    .map((t) => t.toLowerCase());
  return { id, label, keys, terms };
}

/**
 * Every action that has a chord on `os` under `overrides`, grouped as the menu
 * groups it: Файл, Правка, Вид, Сессия, Окно, Справка, then «Прочее» for the
 * rest in registry order. An action in two menus is listed under the first.
 * An unbound action the OS closes by itself (Выход: Alt+F4 on Windows) shows
 * that chord.
 */
export function commandGroups(
  os: Os,
  overrides: Readonly<Record<string, string>>,
): ShortcutGroup[] {
  const model = buildMenuModel(os, overrides, IDLE_CONTEXT);
  const system = new Map(
    actionEntries(model).flatMap((e) => (e.systemChord ? [[e.id, e.systemChord] as const] : [])),
  );
  const byId = new Map(ACTIONS.map((a) => [a.id, a]));
  const seen = new Set<string>();
  const toRow = (a: ActionDef): ShortcutRow | null => {
    const chords = chordsOf(a, overrides, os);
    const shown = chords.length ? chords : system.has(a.id) ? [system.get(a.id)!] : [];
    return shown.length ? row(a.id, a.label, shown, os, a.keywords) : null;
  };

  const groups: ShortcutGroup[] = [];
  for (const entry of model) {
    if (entry.type !== 'submenu' || !MENUS.has(entry.id)) continue;
    const rows: ShortcutRow[] = [];
    for (const id of menuIds(entry.items)) {
      const a = byId.get(id);
      if (!a || seen.has(id)) continue;
      seen.add(id);
      const r = toRow(a);
      if (r) rows.push(r);
    }
    if (rows.length) groups.push({ title: entry.label, rows });
  }
  const rest = ACTIONS.filter((a) => !seen.has(a.id)).flatMap((a) => toRow(a) ?? []);
  if (rest.length) groups.push({ title: OTHER_GROUP, rows: rest });
  return groups;
}

/**
 * Keys that cannot be rebound but are worth knowing: the tab strip (WAI-ARIA
 * tabs), the SFTP panels (commander keys) and menus/dialogs.
 */
export function fixedGroups(os: Os): ShortcutGroup[] {
  const mac = os === 'macos';
  const r = (id: string, label: string, ...chords: string[]) =>
    row(`fixed.${id}`, label, chords, os);
  return [
    {
      title: 'Полоса вкладок',
      rows: [
        r('tabs.step', 'Соседняя вкладка', 'Left', 'Right'),
        r('tabs.ends', 'Первая или последняя вкладка', 'Home', 'End'),
        r('tabs.open', 'Перейти в выбранную вкладку', 'Enter'),
      ],
    },
    {
      title: 'Панель файлов (SFTP)',
      rows: [
        r('files.copy', 'Копировать на другую сторону', 'F5'),
        r('files.mkdir', 'Новая папка', 'F7'),
        r('files.rename', 'Переименовать', 'F2'),
        r('files.delete', 'Удалить', 'Delete', 'F8'),
        r('files.up', 'На уровень вверх', 'Backspace'),
        r('files.open', 'Открыть папку', 'Enter'),
      ],
    },
    {
      title: 'Меню и диалоги',
      rows: [
        // The Menu key exists on PC keyboards only.
        r('menu.context', 'Контекстное меню', 'Shift+F10', ...(mac ? [] : ['ContextMenu'])),
        r('dialog.default', 'Основная кнопка диалога', 'Enter'),
        // HIG: ⌘. cancels like Esc on macOS.
        r('dialog.cancel', 'Отмена, закрыть диалог', 'Escape', ...(mac ? ['Meta+Period'] : [])),
      ],
    },
  ];
}

const compact = (s: string) => s.replace(/[\s+]/g, '');

/**
 * The rows whose label, keywords or chord text contain `query` (case and
 * spaces/«+» ignored, so `ctrl shift t` finds Ctrl+Shift+T); a group whose
 * title matches keeps all its rows. Empty groups are dropped.
 */
export function filterGroups(groups: readonly ShortcutGroup[], query: string): ShortcutGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...groups];
  const cq = compact(q);
  const hit = (t: string) => t.includes(q) || (cq !== '' && compact(t).includes(cq));
  return groups
    .map((g) =>
      hit(g.title.toLowerCase()) ? g : { ...g, rows: g.rows.filter((r) => r.terms.some(hit)) },
    )
    .filter((g) => g.rows.length > 0);
}
