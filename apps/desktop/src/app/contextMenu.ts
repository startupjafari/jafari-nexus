import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import { LogicalPosition } from '@tauri-apps/api/dpi';
import {
  Menu,
  type CheckMenuItemOptions,
  type MenuItemOptions,
  type PredefinedMenuItemOptions,
  type SubmenuOptions,
} from '@tauri-apps/api/menu';

import { keepsNativeContextMenu } from '../boot';
import { describeError } from '../ipc/errors';
import { toast } from '../stores/toasts';

/**
 * Native context menus (Tauri core menu API: NSMenu, Win32 popup menu, GtkMenu),
 * opened by a right click, Shift+F10 or the Menu key.
 *
 * How menus are written here (Apple HIG «Context menus», Windows «Menus and
 * context menus»):
 * - only what applies to the object right now: hide the rest (`cond && {…}`);
 *   Cut/Copy/Paste are the exception — shown disabled (`enabled: false`);
 * - common commands first (Copy/Paste), the destructive one last;
 * - at most about three groups and one submenu level (the types enforce the level);
 * - no keyboard shortcuts in the labels.
 */

/** A command. */
export interface CtxCommand {
  label: string;
  action: () => unknown;
  /** `false` shows it greyed out — only for Cut/Copy/Paste; hide other commands instead. */
  enabled?: boolean;
  /** A check mark: an on/off state or the current choice in a submenu. */
  checked?: boolean;
}

/** `false`/`null`/`undefined` entries are skipped, so `cond && {…}` hides an item. */
type Skipped = false | null | undefined;

/** What a submenu may hold: commands and separators, no deeper submenus. */
export type CtxLeaf = CtxCommand | 'separator' | Skipped;

export interface CtxSubmenu {
  label: string;
  items: readonly CtxLeaf[];
}

export type CtxItem = CtxLeaf | CtxSubmenu;

export type NativeMenuItem =
  MenuItemOptions | CheckMenuItemOptions | PredefinedMenuItemOptions | SubmenuOptions;

export interface Point {
  x: number;
  y: number;
}

/**
 * `&` marks a mnemonic in native menu text on every platform; `&&` is a literal
 * ampersand. Labels carry user text (tab titles, file names), so escape all of it.
 */
export function menuText(label: string): string {
  return label.replace(/&/g, '&&');
}

function report(e: unknown) {
  toast.error(describeError(e));
}

/** Runs a command chosen in a menu; a failure becomes an error toast. */
function run(action: () => unknown) {
  void Promise.resolve().then(action).catch(report);
}

const isSeparator = (n: NativeMenuItem) => 'item' in n && n.item === 'Separator';

/** No separator at either end or next to another one. */
function tidy(items: NativeMenuItem[]): NativeMenuItem[] {
  const out: NativeMenuItem[] = [];
  for (const n of items) {
    if (isSeparator(n) && (out.length === 0 || isSeparator(out[out.length - 1]!))) continue;
    out.push(n);
  }
  while (out.length && isSeparator(out[out.length - 1]!)) out.pop();
  return out;
}

function leaf(item: CtxLeaf): NativeMenuItem[] {
  if (!item) return [];
  if (item === 'separator') return [{ item: 'Separator' }];
  const base: MenuItemOptions = {
    text: menuText(item.label),
    enabled: item.enabled ?? true,
    action: () => run(item.action),
  };
  // A `checked` field is what makes the core build a check item.
  return [item.checked === undefined ? base : { ...base, checked: item.checked }];
}

/** The native item options for `items` (pure: no menu is created). */
export function buildMenuItems(items: readonly CtxItem[]): NativeMenuItem[] {
  return tidy(
    items.flatMap((item): NativeMenuItem[] => {
      if (item && item !== 'separator' && 'items' in item) {
        const sub = tidy(item.items.flatMap(leaf));
        return sub.length ? [{ text: menuText(item.label), items: sub }] : [];
      }
      return leaf(item);
    }),
  );
}

/**
 * The menu on screen. Menus live in the core and the frontend holds a handle;
 * the last one is kept until the next opens, so its commands still arrive while
 * it is shown (GTK shows it without blocking).
 */
let current: Menu | null = null;

/** Shows a native context menu at `at` (CSS pixels in the window) or at the pointer. */
export async function showContextMenu(items: readonly CtxItem[], at?: Point): Promise<void> {
  const native = buildMenuItems(items);
  if (native.length === 0) return;
  try {
    const menu = await Menu.new({ items: native });
    const previous = current;
    current = menu;
    previous?.close().catch(() => {});
    await menu.popup(at ? new LogicalPosition(at.x, at.y) : undefined);
  } catch (e) {
    // Outside Tauri (a plain browser) there are no native menus.
    console.warn('context menu failed', e);
  }
}

type KeyLike = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>;

/** Shift+F10 or the Menu key: the keyboard's way to open a context menu. */
export function isContextMenuKey(e: KeyLike): boolean {
  if (e.key === 'ContextMenu') return true;
  return e.key === 'F10' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
}

/** Below the element's left edge, like a pull-down menu. */
export function belowElement(el: Element): Point {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.bottom) };
}

/**
 * The Menu key and Shift+F10 also make Windows and GTK WebViews fire their own
 * `contextmenu` right after the key: that echo is dropped, the menu is already up.
 */
const KEY_ECHO_MS = 600;
let keyboardOpenedAt = Number.NEGATIVE_INFINITY;

type Targeted = { target?: EventTarget | null; currentTarget?: EventTarget | null };

/**
 * Whether the element's own menu applies to the event. Not when it comes from a
 * dialog rendered elsewhere through a React portal (React bubbles it along the
 * component tree), and not inside text fields (or selected `data-selectable`
 * text): those keep the WebView's Cut/Copy/Paste menu, as boot.ts decides.
 */
function forThisElement(e: Targeted): boolean {
  const { target, currentTarget } = e;
  if (target instanceof Node && currentTarget instanceof Node && !currentTarget.contains(target))
    return false;
  return !(target && keepsNativeContextMenu(target, document.getSelection()?.toString() ?? ''));
}

type MenuKeyEvent = KeyLike & Pick<Event, 'preventDefault' | 'stopPropagation'> & Targeted;

/**
 * Opens the menu when `e` is Shift+F10 or the Menu key; true when it did (the
 * event is then consumed). For `onKeyDown` handlers that handle other keys too.
 */
export function openContextMenuFromKey(
  e: MenuKeyEvent,
  build: () => readonly CtxItem[],
  /** Where to open: below an element, at a point, or a point computed only when needed. */
  anchor: Element | Point | (() => Point),
): boolean {
  if (!isContextMenuKey(e) || !forThisElement(e)) return false;
  e.preventDefault();
  e.stopPropagation();
  keyboardOpenedAt = performance.now();
  const at =
    typeof anchor === 'function'
      ? anchor()
      : anchor instanceof Element
        ? belowElement(anchor)
        : anchor;
  void showContextMenu(build(), at);
  return true;
}

type MenuMouseEvent = Pick<
  MouseEvent,
  'clientX' | 'clientY' | 'preventDefault' | 'stopPropagation'
> &
  Targeted;

/** Opens the menu for a `contextmenu` event (right click, Ctrl+click on macOS). */
export function openContextMenuFromPointer(e: MenuMouseEvent, build: () => readonly CtxItem[]) {
  if (!forThisElement(e)) return;
  // Inner objects win: a row's menu, not the list's around it.
  e.preventDefault();
  e.stopPropagation();
  if (performance.now() - keyboardOpenedAt < KEY_ECHO_MS) {
    // One echo per key press; a right click after it opens normally.
    keyboardOpenedAt = Number.NEGATIVE_INFINITY;
    return;
  }
  void showContextMenu(build(), { x: e.clientX, y: e.clientY });
}

export interface ContextMenuHandlers {
  onContextMenu: (e: ReactMouseEvent) => void;
  onKeyDown: (e: ReactKeyboardEvent) => void;
}

/**
 * Props for an element that has a menu: right click and, while it or something
 * inside it has focus, Shift+F10 / the Menu key (the menu opens below it).
 * `build` runs when the menu opens, so it sees the current state.
 * For rows rendered in a loop; components use `useContextMenu`.
 */
export function contextMenuHandlers(build: () => readonly CtxItem[]): ContextMenuHandlers {
  return {
    onContextMenu: (e) => openContextMenuFromPointer(e, build),
    onKeyDown: (e) => void openContextMenuFromKey(e, build, e.currentTarget),
  };
}

/** `contextMenuHandlers` for a component's own element. */
export function useContextMenu(build: () => readonly CtxItem[]): ContextMenuHandlers {
  return contextMenuHandlers(build);
}
