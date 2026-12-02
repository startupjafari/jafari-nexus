import { useEffect, useId } from 'react';

import { openAuxWindow } from '../../app/auxWindows';
import { OS } from '../../app/platform';
import { cn } from '../../shared/lib/utils';
import { describeError } from '../../ipc/errors';
import { toast } from '../../stores/toasts';
import { useUi } from '../../stores/ui';

/**
 * The main window's former Settings section. Settings now live in their own
 * window (`windows/SettingsWindow.tsx`, panes in `panes.tsx`); whatever still
 * shows this section opens that window and goes back to the terminals.
 */
export function SettingsView() {
  useEffect(() => {
    useUi.getState().setView('terminals');
    openAuxWindow('settings').catch((e) => toast.error(describeError(e)));
  }, []);
  return null;
}

/** A choice of a few values shown side by side (radio group), applied at once. */
export function Segments<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    // As high as the fields and selects beside it (`--h-md`) in either density.
    <div
      role="radiogroup"
      aria-label={label}
      className="flex h-(--h-md) shrink-0 gap-1 rounded-xl bg-muted p-1"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-full rounded-sm px-3 text-sm font-medium whitespace-nowrap transition-colors',
            value === o.value
              ? 'bg-card text-foreground ring-1 ring-border'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Group body by platform. macOS (grouped form) and Linux (GNOME boxed list):
 * one rounded card, rows divided by hairlines. Windows: each row its own
 * card, a few pixels apart (Windows 11 settings cards).
 */
function groupBody(): string {
  return OS === 'windows'
    ? 'flex flex-col gap-1 [&>*]:rounded-lg [&>*]:bg-card [&>*]:ring-1 [&>*]:ring-border'
    : 'flex flex-col divide-y divide-border overflow-hidden rounded-xl bg-card ring-1 ring-border';
}

/**
 * A settings group: its title (+ one-line purpose) above, the rows in a
 * card below — the platforms' settings layout (macOS grouped forms, GNOME
 * preferences groups, Windows settings cards).
 */
export function Section({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <header className="flex items-end gap-3 px-1">
        <div className="min-w-0 flex-1">
          <h2 id={id} className="text-sm font-semibold">
            {title}
          </h2>
          {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
        </div>
        {actions}
      </header>
      <div data-group-body className={groupBody()}>
        {children}
      </div>
    </section>
  );
}

/**
 * A setting: its name (+ hint) on the left, the control on the right; at
 * least `--h-lg` high. Every pane uses it, so labels, hints and controls line
 * up across the window. The label keeps 160 px: where the control does not fit
 * beside it (the narrowest window, a long value), the control goes under the
 * label instead of pushing the row wider than the window.
 */
export function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-(--h-lg) flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-1">
      <div className="min-w-40 flex-1">
        <p className="text-sm font-medium break-words">{label}</p>
        {hint && <p className="text-xs break-words text-muted-foreground">{hint}</p>}
      </div>
      <div className="flex max-w-full min-w-0 items-center gap-2">{children}</div>
    </div>
  );
}

/**
 * A block of a settings group that is not one setting (an intro, an import
 * form, a list): the rows' side padding, so its text lines up with theirs.
 */
export function GroupBlock({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return <div className={cn('px-4 py-3', className)}>{children}</div>;
}
