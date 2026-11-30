import { useEffect, type ReactNode } from 'react';
import { Activity, Network, Settings2 } from 'lucide-react';

import { useUi, type View } from '../stores/ui';

/** Sections in rail order; Alt+<n> switches to the n-th one. */
export const NAV: { view: View; label: string; icon: ReactNode }[] = [
  { view: 'connections', label: 'Подключения', icon: <Network size={18} /> },
  { view: 'diagnostics', label: 'Диагностика', icon: <Activity size={18} /> },
  { view: 'settings', label: 'Настройки', icon: <Settings2 size={18} /> },
];

/** Section for an Alt+digit keystroke, if any. */
export function viewForShortcut(
  e: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'code'>,
): View | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  const m = /^Digit([1-9])$/.exec(e.code);
  return m ? (NAV[Number(m[1]) - 1]?.view ?? null) : null;
}

export function AppShell({ children }: { children: ReactNode }) {
  const { view, setView } = useUi();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = viewForShortcut(e);
      if (target) {
        e.preventDefault();
        setView(target);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setView]);

  return (
    <div className="flex h-full">
      <nav
        aria-label="Разделы"
        className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-3"
      >
        <img src="/icon.png" alt="Jafari Nexus" className="mb-3 size-7" draggable={false} />
        {NAV.map((item, i) => (
          <button
            key={item.view}
            type="button"
            title={`${item.label} (Alt+${i + 1})`}
            aria-label={item.label}
            aria-keyshortcuts={`Alt+${i + 1}`}
            aria-current={view === item.view ? 'page' : undefined}
            onClick={() => setView(item.view)}
            className={`relative flex size-10 items-center justify-center rounded-lg transition-colors ${
              view === item.view
                ? 'bg-accent-soft text-accent'
                : 'text-muted hover:bg-surface-2 hover:text-fg'
            }`}
          >
            {view === item.view && (
              <span className="absolute top-2 bottom-2 -left-2 w-0.5 rounded bg-accent" />
            )}
            {item.icon}
          </button>
        ))}
      </nav>
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
