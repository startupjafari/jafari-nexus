import { useState, type ReactNode } from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../shared/ui/dropdown-menu';

export interface MenuItem {
  label: string;
  hint?: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export type MenuEntry = MenuItem | 'separator' | { heading: string } | { custom: ReactNode };

/**
 * A button that opens a menu — StudentHub's DropdownMenu (Radix): keyboard
 * (Enter/Space/arrows, typeahead, Esc returns focus), rounded popover.
 * `items` may be a function: evaluated when the menu opens.
 */
export function MenuButton({
  label,
  children,
  items,
  align = 'left',
  className = '',
}: {
  label: string;
  children: ReactNode;
  items: MenuEntry[] | (() => MenuEntry[]);
  align?: 'left' | 'right';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const entries = open ? (typeof items === 'function' ? items() : items) : [];
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger aria-label={label} title={label} className={className}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={label}
        align={align === 'right' ? 'end' : 'start'}
        className="min-w-60"
      >
        {entries.map((entry, i) => {
          if (entry === 'separator') return <DropdownMenuSeparator key={i} />;
          if ('heading' in entry)
            return (
              <DropdownMenuLabel
                key={i}
                className="text-caption font-semibold tracking-wide text-muted-foreground uppercase"
              >
                {entry.heading}
              </DropdownMenuLabel>
            );
          if ('custom' in entry) return <div key={i}>{entry.custom}</div>;
          return (
            <DropdownMenuItem
              key={i}
              disabled={entry.disabled}
              variant={entry.danger ? 'destructive' : 'default'}
              onSelect={() => entry.onSelect()}
            >
              {entry.icon ?? <span className="size-4" aria-hidden />}
              <span className="flex-1 truncate">{entry.label}</span>
              {entry.hint && (
                <span className="text-caption text-muted-foreground">{entry.hint}</span>
              )}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
