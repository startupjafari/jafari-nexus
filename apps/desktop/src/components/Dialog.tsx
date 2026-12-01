import type { ReactNode } from 'react';

import {
  Dialog as KitDialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../shared/ui/dialog';

/**
 * Modal on StudentHub's Dialog (Radix): focus trap, Esc, portal, the window
 * grows from the control that opened it. Select/Popover inside work (a native
 * <dialog> would trap their portals).
 */
export function Dialog({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  width = 460,
}: {
  open: boolean;
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  return (
    <KitDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        style={{ maxWidth: `min(${width}px, calc(100% - 2rem))` }}
        className="gap-5 sm:max-w-none"
        onOpenAutoFocus={(e) => {
          // Focus the first field (as autoFocus intends), not the close button.
          const el = (e.currentTarget as HTMLElement).querySelector<HTMLElement>(
            '[data-autofocus], input:not([type=hidden]):not([type=checkbox]):not([disabled]), textarea',
          );
          if (el) {
            e.preventDefault();
            el.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? (
            <DialogDescription>{description}</DialogDescription>
          ) : (
            <DialogDescription className="sr-only">{title}</DialogDescription>
          )}
        </DialogHeader>
        <div className="min-w-0">{children}</div>
        {footer && <DialogFooter className="sm:justify-end">{footer}</DialogFooter>}
      </DialogContent>
    </KitDialog>
  );
}
