import { useEffect, useRef, useState, type ReactNode } from 'react';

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
 * A button that opens a small menu. Keyboard: Enter/Space/ArrowDown open it,
 * arrows move, Enter selects, Esc closes and returns focus to the button.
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
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const entries = open ? (typeof items === 'function' ? items() : items) : [];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (
        !panel.current?.contains(e.target as Node) &&
        !button.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    panel.current?.querySelector<HTMLElement>('[role=menuitem]:not([disabled])')?.focus();
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const items = [
      ...(panel.current?.querySelectorAll<HTMLElement>('[role=menuitem]:not([disabled])') ?? []),
    ];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(i + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i - 1 + items.length) % items.length]?.focus();
    }
  };

  return (
    <div className="relative">
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={className}
      >
        {children}
      </button>
      {open && (
        <div
          ref={panel}
          role="menu"
          aria-label={label}
          onKeyDown={onKeyDown}
          className={`absolute top-full z-40 mt-1 min-w-56 rounded-lg border border-border bg-surface py-1 shadow-[var(--nx-shadow)] ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {entries.map((entry, i) => {
            if (entry === 'separator')
              return <div key={i} className="my-1 border-t border-border" />;
            if ('heading' in entry)
              return (
                <p
                  key={i}
                  className="px-3 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide text-faint uppercase"
                >
                  {entry.heading}
                </p>
              );
            if ('custom' in entry) return <div key={i}>{entry.custom}</div>;
            return (
              <button
                key={i}
                type="button"
                role="menuitem"
                disabled={entry.disabled}
                onClick={() => {
                  setOpen(false);
                  entry.onSelect();
                }}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-surface-2 focus:bg-surface-2 focus:outline-none disabled:opacity-40 ${
                  entry.danger ? 'text-danger' : 'text-fg'
                }`}
              >
                <span className="flex w-4 justify-center text-muted">{entry.icon}</span>
                <span className="flex-1 truncate">{entry.label}</span>
                {entry.hint && <span className="text-[11px] text-faint">{entry.hint}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
