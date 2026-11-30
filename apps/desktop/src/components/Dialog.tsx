import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

import { IconButton } from './Button';

/**
 * Modal built on the native <dialog>: focus trapping, Esc and top-layer
 * stacking come from the platform, so no portal or extra library is needed.
 */
export function Dialog({
  open,
  title,
  onClose,
  children,
  footer,
  width = 440,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      // showModal() focuses the first focusable element (the close button);
      // put the cursor in the first field instead, as autoFocus intends.
      el.querySelector<HTMLElement>(
        'input:not([type=hidden]):not([type=checkbox]):not([disabled]), textarea, select',
      )?.focus();
    }
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // WebKitGTK may close a modal on Esc without a cancel event: keep React
      // state in sync with however the dialog was closed.
      onClose={() => {
        if (open) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      className="m-auto rounded-lg border border-border bg-surface p-0 text-fg shadow-[var(--nx-shadow)]"
      style={{ width }}
    >
      {open && (
        <div className="flex flex-col">
          <header className="flex items-center justify-between border-b border-border px-4 py-3">
            <h2 className="text-sm font-semibold">{title}</h2>
            <IconButton label="Закрыть" icon={<X size={14} />} onClick={onClose} />
          </header>
          <div className="px-4 py-4">{children}</div>
          {footer && (
            <footer className="flex justify-end gap-2 border-t border-border px-4 py-3">
              {footer}
            </footer>
          )}
        </div>
      )}
    </dialog>
  );
}
