import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import { fuzzyFilter } from './fuzzy';

export interface PickItem {
  id: string;
  label: string;
  /** Second line / right side, also searched. */
  detail?: string;
  group?: string;
  /** Extra search words, not shown. */
  keywords?: string;
  hint?: string | null;
  icon?: ReactNode;
  run: (alt: boolean) => void;
}

/**
 * Keyboard-first list in a modal: type to filter, ↑/↓ to move, Enter to run
 * (Ctrl+Enter = the alternative action), Esc to close.
 */
export function QuickPick({
  open,
  label,
  placeholder,
  items,
  onClose,
  footer,
  empty = 'Ничего не найдено',
}: {
  open: boolean;
  label: string;
  placeholder: string;
  items: PickItem[];
  onClose: () => void;
  footer?: ReactNode;
  empty?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      input.current?.focus();
    }
    if (!open && el.open) el.close();
  }, [open]);

  const shown = useMemo(
    () =>
      fuzzyFilter(
        items,
        query,
        (i) => `${i.label} ${i.detail ?? ''} ${i.group ?? ''} ${i.keywords ?? ''}`,
      ).slice(0, 200),
    [items, query],
  );
  const current = Math.min(active, Math.max(0, shown.length - 1));

  useEffect(() => {
    list.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const close = () => {
    setQuery('');
    setActive(0);
    onClose();
  };
  const run = (item: PickItem | undefined, alt: boolean) => {
    if (!item) return;
    close();
    // After the dialog has closed and the browser has put focus back where it
    // was — otherwise that restore steals focus from what the item opens.
    setTimeout(() => item.run(alt), 0);
  };

  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClose={() => {
        if (open) close();
      }}
      className="mx-auto mt-[12vh] w-[560px] max-w-[90vw] rounded-lg border border-border bg-card p-0 text-foreground shadow-float"
    >
      {open && (
        <div className="flex max-h-[60vh] flex-col">
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={shown[current] ? `${listId}-${current}` : undefined}
            aria-label={label}
            placeholder={placeholder}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((current + 1) % Math.max(1, shown.length));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((current - 1 + shown.length) % Math.max(1, shown.length));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                run(shown[current], e.ctrlKey || e.metaKey);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                close();
              }
            }}
            className="h-11 border-b border-border bg-transparent px-4 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
          />
          <ul
            ref={list}
            id={listId}
            role="listbox"
            aria-label={label}
            className="min-h-0 flex-1 overflow-auto py-1"
          >
            {shown.length === 0 && (
              <li className="px-4 py-3 text-[13px] text-muted-foreground">{empty}</li>
            )}
            {shown.map((item, i) => (
              <li
                key={item.id}
                id={`${listId}-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === current}
                onMouseMove={() => setActive(i)}
                onClick={(e) => run(item, e.ctrlKey || e.metaKey)}
                className={`flex cursor-pointer items-center gap-2.5 px-4 py-1.5 text-[13px] ${
                  i === current ? 'bg-primary/10 text-foreground' : 'text-foreground'
                }`}
              >
                {item.icon && <span className="shrink-0 text-muted-foreground">{item.icon}</span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{item.label}</span>
                  {item.detail && (
                    <span className="block truncate font-mono text-[11px] text-muted-foreground">
                      {item.detail}
                    </span>
                  )}
                </span>
                {item.group && (
                  <span className="shrink-0 text-[11px] text-muted-foreground/70">
                    {item.group}
                  </span>
                )}
                {item.hint && (
                  <kbd className="shrink-0 rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {item.hint}
                  </kbd>
                )}
              </li>
            ))}
          </ul>
          {footer && (
            <div className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground/70">
              {footer}
            </div>
          )}
        </div>
      )}
    </dialog>
  );
}
