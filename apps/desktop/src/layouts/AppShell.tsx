import { useEffect, useRef, type ReactNode } from 'react';
import {
  Activity,
  FolderTree,
  Network,
  Settings2,
  SquareTerminal,
  TextCursorInput,
} from 'lucide-react';

import { SECTIONS } from '../app/shortcuts';
import { useUi, type View } from '../stores/ui';

const META: Record<View, { label: string; icon: ReactNode }> = {
  terminals: { label: 'Терминалы', icon: <SquareTerminal size={18} /> },
  connections: { label: 'Подключения', icon: <Network size={18} /> },
  files: { label: 'Файлы (SFTP)', icon: <FolderTree size={18} /> },
  snippets: { label: 'Сниппеты', icon: <TextCursorInput size={18} /> },
  diagnostics: { label: 'Диагностика', icon: <Activity size={18} /> },
  settings: { label: 'Настройки', icon: <Settings2 size={18} /> },
};

export function AppShell({ children }: { children: ReactNode }) {
  const { view, setView } = useUi();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  // Switching sections moves keyboard focus to the start of the content.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!main.current?.contains(document.activeElement)) main.current?.focus();
  }, [view]);
  return (
    <div className="flex h-full">
      <nav
        aria-label="Разделы"
        className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-3"
      >
        <img src="/icon.png" alt="Jafari Nexus" className="mb-3 size-7" draggable={false} />
        {SECTIONS.map((item, i) => (
          <button
            key={item}
            type="button"
            title={`${META[item].label} (Ctrl+Shift+${i + 1})`}
            aria-label={META[item].label}
            aria-keyshortcuts={`Control+Shift+${i + 1}`}
            aria-current={view === item ? 'page' : undefined}
            onClick={() => setView(item)}
            className={`relative flex size-10 items-center justify-center rounded-lg transition-colors ${
              view === item
                ? 'bg-accent-soft text-accent'
                : 'text-muted hover:bg-surface-2 hover:text-fg'
            }`}
          >
            {view === item && (
              <span className="absolute top-2 bottom-2 -left-2 w-0.5 rounded bg-accent" />
            )}
            {META[item].icon}
          </button>
        ))}
      </nav>
      <main ref={main} tabIndex={-1} className="flex min-w-0 flex-1 flex-col focus:outline-none">
        {children}
      </main>
    </div>
  );
}
