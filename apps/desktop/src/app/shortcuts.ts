import type { Direction } from '../features/workspace/layout';
import type { View } from '../stores/ui';

/**
 * Application actions and their keyboard chords. Defaults avoid what shells
 * use: Ctrl+Shift+<key> (terminal-app convention) and Alt+<digit/arrow>.
 * The user can rebind any action (Settings → Горячие клавиши); custom chords
 * must also stay out of the shell's way (see `validateChord`).
 */
export type AppAction =
  | { type: 'nav'; view: View }
  | { type: 'newTerminal' }
  | { type: 'closePane' }
  | { type: 'nextTab' }
  | { type: 'prevTab' }
  | { type: 'gotoTab'; index: number }
  | { type: 'moveTab'; delta: 1 | -1 }
  | { type: 'renameTab' }
  | { type: 'split'; direction: 'row' | 'column' }
  | { type: 'focusPane'; dir: Direction }
  | { type: 'resizePane'; delta: number }
  | { type: 'saveWorkspace' }
  | { type: 'copy' }
  | { type: 'paste' }
  | { type: 'palette' }
  | { type: 'search' }
  | { type: 'snippetPicker' }
  | { type: 'broadcast' }
  | { type: 'toggleLogging' }
  | { type: 'history' }
  | { type: 'create'; what: 'server' | 'tunnel' | 'snippet' | 'group' };

/** Sections in rail order; Ctrl+Shift+<n> opens the n-th. */
export const SECTIONS: View[] = [
  'terminals',
  'connections',
  'files',
  'snippets',
  'diagnostics',
  'settings',
];

export const VIEW_LABELS: Record<View, string> = {
  terminals: 'Терминалы',
  connections: 'Подключения',
  files: 'Файлы (SFTP)',
  snippets: 'Сниппеты',
  diagnostics: 'Диагностика',
  settings: 'Настройки',
};

export interface ActionDef {
  /** Stable id, also the key in `settings.keybindings`. */
  id: string;
  label: string;
  group: string;
  /** Default chord, or null (palette only). */
  chord: string | null;
  action: AppAction;
  /** English words for the palette search (works with any keyboard layout). */
  keywords?: string;
}

const DIRS: [Direction, string, string][] = [
  ['left', 'Left', 'влево'],
  ['right', 'Right', 'вправо'],
  ['up', 'Up', 'вверх'],
  ['down', 'Down', 'вниз'],
];

export const ACTIONS: ActionDef[] = [
  {
    id: 'palette',
    label: 'Палитра команд',
    group: 'Общее',
    chord: 'Ctrl+Shift+P',
    keywords: 'command palette',
    action: { type: 'palette' },
  },
  ...SECTIONS.map((view, i) => ({
    id: `nav.${view}`,
    label: `Открыть раздел «${VIEW_LABELS[view]}»`,
    group: 'Разделы',
    chord: `Ctrl+Shift+${i + 1}`,
    keywords: `open section ${view}`,
    action: { type: 'nav', view } as AppAction,
  })),
  {
    id: 'history',
    label: 'История подключений',
    group: 'Разделы',
    chord: null,
    keywords: 'history recent connections',
    action: { type: 'history' },
  },
  {
    id: 'create.server',
    label: 'Добавить сервер',
    group: 'Создать',
    chord: null,
    keywords: 'add new server ssh profile host',
    action: { type: 'create', what: 'server' },
  },
  {
    id: 'create.tunnel',
    label: 'Новый туннель',
    group: 'Создать',
    chord: null,
    keywords: 'add new tunnel port forward socks',
    action: { type: 'create', what: 'tunnel' },
  },
  {
    id: 'create.snippet',
    label: 'Новый сниппет',
    group: 'Создать',
    chord: null,
    keywords: 'add new snippet command',
    action: { type: 'create', what: 'snippet' },
  },
  {
    id: 'create.group',
    label: 'Новая группа серверов',
    group: 'Создать',
    chord: null,
    keywords: 'add new group folder',
    action: { type: 'create', what: 'group' },
  },
  {
    id: 'newTerminal',
    label: 'Новый терминал',
    group: 'Вкладки',
    chord: 'Ctrl+Shift+T',
    keywords: 'new terminal tab shell',
    action: { type: 'newTerminal' },
  },
  {
    id: 'closePane',
    label: 'Закрыть панель',
    group: 'Вкладки',
    chord: 'Ctrl+Shift+W',
    keywords: 'close pane',
    action: { type: 'closePane' },
  },
  {
    id: 'nextTab',
    label: 'Следующая вкладка',
    group: 'Вкладки',
    chord: 'Ctrl+Tab',
    keywords: 'next tab',
    action: { type: 'nextTab' },
  },
  {
    id: 'prevTab',
    label: 'Предыдущая вкладка',
    group: 'Вкладки',
    chord: 'Ctrl+Shift+Tab',
    keywords: 'previous tab',
    action: { type: 'prevTab' },
  },
  ...Array.from({ length: 9 }, (_, i) => ({
    id: `gotoTab.${i + 1}`,
    label: `Перейти на вкладку ${i + 1}`,
    group: 'Вкладки',
    chord: `Alt+${i + 1}`,
    keywords: `go to tab ${i + 1}`,
    action: { type: 'gotoTab', index: i } as AppAction,
  })),
  {
    id: 'moveTab.left',
    label: 'Сдвинуть вкладку влево',
    group: 'Вкладки',
    chord: 'Ctrl+Shift+PageUp',
    keywords: 'move tab left',
    action: { type: 'moveTab', delta: -1 },
  },
  {
    id: 'moveTab.right',
    label: 'Сдвинуть вкладку вправо',
    group: 'Вкладки',
    chord: 'Ctrl+Shift+PageDown',
    keywords: 'move tab right',
    action: { type: 'moveTab', delta: 1 },
  },
  {
    id: 'renameTab',
    label: 'Переименовать вкладку',
    group: 'Вкладки',
    chord: 'Ctrl+Shift+R',
    keywords: 'rename tab',
    action: { type: 'renameTab' },
  },
  {
    id: 'saveWorkspace',
    label: 'Сохранить workspace',
    group: 'Вкладки',
    chord: 'Ctrl+Shift+S',
    keywords: 'save workspace',
    action: { type: 'saveWorkspace' },
  },
  {
    id: 'split.right',
    label: 'Разделить вправо',
    group: 'Панели',
    chord: 'Ctrl+Shift+D',
    keywords: 'split right vertical',
    action: { type: 'split', direction: 'row' },
  },
  {
    id: 'split.down',
    label: 'Разделить вниз',
    group: 'Панели',
    chord: 'Ctrl+Shift+E',
    keywords: 'split down horizontal',
    action: { type: 'split', direction: 'column' },
  },
  ...DIRS.map(([dir, key, ru]) => ({
    id: `focusPane.${dir}`,
    label: `Фокус на панель ${ru}`,
    group: 'Панели',
    chord: `Alt+${key}`,
    keywords: `focus pane ${dir}`,
    action: { type: 'focusPane', dir } as AppAction,
  })),
  ...DIRS.map(([dir, key, ru]) => ({
    id: `resizePane.${dir}`,
    label: `Граница панели ${ru}`,
    group: 'Панели',
    chord: `Alt+Shift+${key}`,
    keywords: `resize pane ${dir}`,
    action: {
      type: 'resizePane',
      delta: dir === 'right' || dir === 'down' ? 0.05 : -0.05,
    } as AppAction,
  })),
  {
    id: 'copy',
    label: 'Копировать выделение',
    group: 'Терминал',
    chord: 'Ctrl+Shift+C',
    keywords: 'copy selection',
    action: { type: 'copy' },
  },
  {
    id: 'paste',
    label: 'Вставить',
    group: 'Терминал',
    chord: 'Ctrl+Shift+V',
    keywords: 'paste',
    action: { type: 'paste' },
  },
  {
    id: 'search',
    label: 'Поиск в терминале',
    group: 'Терминал',
    chord: 'Ctrl+Shift+F',
    keywords: 'search find terminal',
    action: { type: 'search' },
  },
  {
    id: 'snippetPicker',
    label: 'Вставить сниппет',
    group: 'Терминал',
    chord: 'Ctrl+Shift+L',
    keywords: 'snippet insert',
    action: { type: 'snippetPicker' },
  },
  {
    id: 'broadcast',
    label: 'Broadcast: выбрать сессии / выключить',
    group: 'Терминал',
    chord: 'Ctrl+Shift+B',
    keywords: 'broadcast multiple sessions',
    action: { type: 'broadcast' },
  },
  {
    id: 'toggleLogging',
    label: 'Запись лога сессии: вкл/выкл',
    group: 'Терминал',
    chord: null,
    keywords: 'log logging record session',
    action: { type: 'toggleLogging' },
  },
];

const BY_ID = new Map(ACTIONS.map((a) => [a.id, a]));

type Chord = Pick<KeyboardEvent, 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey' | 'code' | 'key'>;

const CODE_NAMES: Record<string, string> = {
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  Slash: 'Slash',
  Backslash: 'Backslash',
  Comma: 'Comma',
  Period: 'Period',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  Backquote: 'Backquote',
  Minus: 'Minus',
  Equal: 'Equal',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
};

/** Layout-independent chord text (`Ctrl+Shift+T`), or null for bare modifiers. */
export function chordOf(e: Chord): string | null {
  let key: string | null = null;
  const c = e.code;
  if (/^Key[A-Z]$/.test(c)) key = c.slice(3);
  else if (/^Digit[0-9]$/.test(c)) key = c.slice(5);
  else if (/^F([1-9]|1[0-2])$/.test(c)) key = c;
  else if (CODE_NAMES[c]) key = CODE_NAMES[c];
  else if (
    [
      'Tab',
      'PageUp',
      'PageDown',
      'Home',
      'End',
      'Insert',
      'Delete',
      'Space',
      'Enter',
      'Backspace',
      'Escape',
    ].includes(c)
  )
    key = c;
  if (!key) return null;
  const mods = [
    e.ctrlKey && 'Ctrl',
    e.altKey && 'Alt',
    e.shiftKey && 'Shift',
    e.metaKey && 'Meta',
  ].filter(Boolean);
  return [...mods, key].join('+');
}

/**
 * Custom chords must not take keys the shell needs: they need Ctrl+Shift,
 * Alt (with something other than a letter — Alt+letter is readline) or
 * Ctrl+Alt. Returns a reason or null when fine.
 */
export function validateChord(chord: string): string | null {
  const parts = chord.split('+');
  const key = parts[parts.length - 1] ?? '';
  const has = (m: string) => parts.slice(0, -1).includes(m);
  if (has('Meta')) return 'Клавиша Meta/Win не поддерживается';
  if (key === 'Escape' || key === 'Enter' || key === 'Backspace')
    return 'Эта клавиша нужна терминалу';
  if (has('Ctrl') && (has('Shift') || has('Alt'))) return null;
  if (has('Alt') && !has('Ctrl') && !/^[A-Z]$/.test(key)) return null;
  if (has('Alt')) return 'Alt+буква занята readline (Alt+B, Alt+F…) — добавьте Ctrl или Shift';
  return 'Нужен Ctrl+Shift, Ctrl+Alt или Alt (без буквы): иначе клавиша уйдёт из терминала';
}

let custom: Record<string, string> = {};
let index = buildIndex();

function buildIndex(): Map<string, ActionDef> {
  const m = new Map<string, ActionDef>();
  for (const a of ACTIONS) {
    const chord = custom[a.id] ?? a.chord;
    if (chord && chord !== 'none' && !m.has(chord)) m.set(chord, a);
  }
  return m;
}

/** Applies `settings.keybindings` (id → chord, `none` = unbound). */
export function setCustomBindings(map: Record<string, string> | undefined) {
  custom = { ...(map ?? {}) };
  index = buildIndex();
}

/** The chord currently bound to an action (custom or default), or null. */
export function chordFor(id: string): string | null {
  const c = custom[id] ?? BY_ID.get(id)?.chord ?? null;
  return c === 'none' ? null : c;
}

/** Another action already using `chord`, if any. */
export function conflictFor(id: string, chord: string): ActionDef | null {
  const owner = index.get(chord);
  return owner && owner.id !== id ? owner : null;
}

export function appShortcut(e: Chord): AppAction | null {
  const chord = chordOf(e);
  return chord ? (index.get(chord)?.action ?? null) : null;
}

/** Shortcut text for menus and tooltips (follows custom bindings). */
export const SHORTCUT_LABELS = {
  get newTerminal() {
    return chordFor('newTerminal') ?? '—';
  },
  get closePane() {
    return chordFor('closePane') ?? '—';
  },
  get splitRight() {
    return chordFor('split.right') ?? '—';
  },
  get splitDown() {
    return chordFor('split.down') ?? '—';
  },
  get renameTab() {
    return chordFor('renameTab') ?? '—';
  },
  get saveWorkspace() {
    return chordFor('saveWorkspace') ?? '—';
  },
  get palette() {
    return chordFor('palette') ?? '—';
  },
  focusPane: 'Alt+стрелки',
  resizePane: 'Alt+Shift+стрелки',
  gotoTab: 'Alt+1…9',
};
