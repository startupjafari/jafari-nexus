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
    <div role="radiogroup" aria-label={label} className="flex gap-0.5 rounded-lg bg-muted p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-(--control-sm) rounded-md px-3 text-sm font-medium transition-colors',
            value === o.value
              ? 'bg-card text-foreground shadow-sm ring-1 ring-foreground/10'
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
    ? 'flex flex-col gap-1 [&>*]:rounded-lg [&>*]:bg-card [&>*]:ring-1 [&>*]:ring-foreground/10'
    : 'flex flex-col divide-y divide-border overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10';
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

/** A setting: its name (+ hint) on the left, the control on the right; 36 px (40 comfortable). */
export function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-(--control-xl) items-center justify-between gap-4 px-4 py-1.5">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}
