/**
 * Stand-in for `@tauri-apps/api/menu` in jsdom tests:
 *
 *   vi.mock('@tauri-apps/api/menu', () => import('../../test/nativeMenu'));
 *
 * Menus "shown" with `popup` are recorded; `menuLabels()` reads the last one as
 * text and `chooseMenuItem()` runs a command as if it was clicked.
 */
import type { MenuOptions } from '@tauri-apps/api/menu';

import type { NativeMenuItem, Point } from '../app/contextMenu';

export interface ShownMenu {
  items: NativeMenuItem[];
  at: Point | null;
  closed: boolean;
}

export const shownMenus: ShownMenu[] = [];

export function resetMenus() {
  shownMenus.length = 0;
}

export class Menu {
  private readonly record: ShownMenu;

  private constructor(items: NativeMenuItem[]) {
    this.record = { items, at: null, closed: false };
  }

  static async new(opts: MenuOptions = {}): Promise<Menu> {
    return new Menu((opts.items ?? []) as NativeMenuItem[]);
  }

  async popup(at?: { x: number; y: number }): Promise<void> {
    this.record.at = at ? { x: at.x, y: at.y } : null;
    shownMenus.push(this.record);
  }

  async close(): Promise<void> {
    this.record.closed = true;
  }
}

export function lastMenu(): ShownMenu | undefined {
  return shownMenus[shownMenus.length - 1];
}

/** Native `&&` back to `&`. */
const plain = (text: string) => text.replace(/&&/g, '&');

/**
 * One line per item: `---` for a separator, `Label ▸` for a submenu (its items
 * follow, indented by two spaces), `✓ ` / `☐ ` before check items and ` (off)`
 * after disabled ones.
 */
export function describeItems(items: NativeMenuItem[], indent = ''): string[] {
  return items.flatMap((n) => {
    if ('item' in n) return [`${indent}---`];
    if ('items' in n && n.items) {
      return [
        `${indent}${plain(n.text)} ▸`,
        ...describeItems(n.items as NativeMenuItem[], `${indent}  `),
      ];
    }
    const o = n as { text: string; enabled?: boolean; checked?: boolean };
    const mark = o.checked === undefined ? '' : o.checked ? '✓ ' : '☐ ';
    return [`${indent}${mark}${plain(o.text)}${o.enabled === false ? ' (off)' : ''}`];
  });
}

/** The last menu shown, as `describeItems` lines (empty when none). */
export function menuLabels(): string[] {
  const m = lastMenu();
  return m ? describeItems(m.items) : [];
}

/** Runs the command at `path` (submenu label, then item label) of the last menu. */
export function chooseMenuItem(...path: string[]) {
  let items = lastMenu()?.items ?? [];
  for (const [i, label] of path.entries()) {
    const found = items.find((n) => 'text' in n && n.text !== undefined && plain(n.text) === label);
    if (!found) throw new Error(`no menu item «${label}» in [${describeItems(items).join(', ')}]`);
    if (i < path.length - 1) {
      items = ('items' in found ? (found.items ?? []) : []) as NativeMenuItem[];
      continue;
    }
    const o = found as { enabled?: boolean; action?: (id: string) => void };
    if (o.enabled === false) throw new Error(`menu item «${label}» is disabled`);
    o.action?.(label);
  }
}
