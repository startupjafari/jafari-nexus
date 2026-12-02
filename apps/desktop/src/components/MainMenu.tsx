import { useRef, useState } from 'react';
import { Menu as MenuIcon } from 'lucide-react';

import { runActionFrom } from '../app/actions';
import { menuContext } from '../app/menu';
import { buildMenuModel, type ActionEntry, type MenuEntry } from '../app/menuModel';
import { ariaChord, formatChord, OS } from '../app/platform';
import { actionById, currentBindings, useBindings } from '../app/shortcuts';
import { getTerm } from '../features/terminal/registry';
import { cn } from '../shared/lib/utils';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../shared/ui/dropdown-menu';
import { activeSessionId } from '../stores/layout';
import { useUi } from '../stores/ui';

export const MAIN_MENU_LABEL = 'Главное меню';

/** Where keyboard focus goes after a command: the terminal, or the page. */
function focusWork() {
  if (useUi.getState().view === 'terminals') {
    const sid = activeSessionId();
    const term = sid ? getTerm(sid) : undefined;
    if (term) {
      term.term.focus();
      return;
    }
  }
  document.querySelector<HTMLElement>('main')?.focus();
}

/**
 * The «≡» main menu of Windows and Linux (they get no menu bar): the macOS
 * menu bar's submenus — Файл, Правка, Вид, Сессия, Окно, Справка — then
 * Настройки and Выход (`menuModel`), each command with its current chord.
 * Commands that cannot run now are greyed out.
 */
export function MainMenu({
  side = 'bottom',
  className,
}: {
  side?: 'bottom' | 'right';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  // Chosen command: runs once the menu has closed (and focus is ours again).
  const chosen = useRef<ActionEntry | null>(null);
  useBindings();
  const model = open ? buildMenuModel(OS, currentBindings(), menuContext()) : [];

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        aria-label={MAIN_MENU_LABEL}
        title={MAIN_MENU_LABEL}
        className={cn(
          'flex size-(--control-md) shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground',
          className,
        )}
      >
        <MenuIcon className="size-4" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={MAIN_MENU_LABEL}
        side={side}
        align="start"
        className="min-w-56"
        onCloseAutoFocus={(e) => {
          const entry = chosen.current;
          if (!entry) return;
          chosen.current = null;
          // Not back to «≡»: to the terminal (paste, search) or the page; a
          // dialog the command opens takes focus itself.
          e.preventDefault();
          focusWork();
          const def = actionById(entry.id);
          if (def) void runActionFrom('menu', def);
        }}
      >
        <Entries entries={model} onPick={(entry) => (chosen.current = entry)} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Entries({
  entries,
  onPick,
}: {
  entries: readonly MenuEntry[];
  onPick: (entry: ActionEntry) => void;
}) {
  // Plain items line up with check items when a list has both.
  const inset = entries.some((e) => e.type === 'action' && e.checked !== undefined);
  return entries.map((e, i) => {
    switch (e.type) {
      case 'separator':
        return <DropdownMenuSeparator key={`sep-${i}`} />;
      case 'role':
        // macOS only: the system implements these in its menu bar.
        return null;
      case 'submenu':
        return (
          <DropdownMenuSub key={e.id}>
            <DropdownMenuSubTrigger inset={inset}>{e.label}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-56">
              <Entries entries={e.items} onPick={onPick} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
      case 'action': {
        const chord = e.chord ?? e.systemChord ?? null;
        const content = (
          <>
            <span className="min-w-0 flex-1 truncate">{e.label}</span>
            {chord && (
              <span className="ml-auto pl-6 text-caption text-muted-foreground">
                {formatChord(chord)}
              </span>
            )}
          </>
        );
        const common = {
          disabled: !e.enabled,
          'aria-keyshortcuts': e.chord ? ariaChord(e.chord) : undefined,
          onSelect: () => onPick(e),
        };
        return e.checked !== undefined ? (
          <DropdownMenuCheckboxItem key={e.id} checked={e.checked} {...common}>
            {content}
          </DropdownMenuCheckboxItem>
        ) : (
          <DropdownMenuItem key={e.id} inset={inset} {...common}>
            {content}
          </DropdownMenuItem>
        );
      }
    }
  });
}
