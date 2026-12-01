import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  FolderTree,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  SquareTerminal,
  TextCursorInput,
  type LucideIcon,
} from 'lucide-react';

import { ariaChord, formatChord, isMac } from '../app/platform';
import { chordFor, SECTIONS, useBindings } from '../app/shortcuts';
import { applyDensity } from '../app/appearance';
import { MainMenu } from '../components/MainMenu';
import { cn } from '../shared/lib/utils';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../shared/ui/tooltip';
import { useSettings } from '../stores/settings';
import { useUi, type View } from '../stores/ui';

const META: Record<View, { label: string; hint: string; icon: LucideIcon }> = {
  terminals: { label: 'Терминалы', hint: 'Вкладки и панели', icon: SquareTerminal },
  connections: { label: 'Подключения', hint: 'Серверы, туннели, история', icon: Network },
  files: { label: 'Файлы', hint: 'SFTP', icon: FolderTree },
  snippets: { label: 'Сниппеты', hint: 'Сохранённые команды', icon: TextCursorInput },
  diagnostics: { label: 'Диагностика', hint: 'Проверки и отчёт', icon: Activity },
  settings: { label: 'Настройки', hint: 'Тема, терминал, клавиши', icon: Settings2 },
};

const COLLAPSED_KEY = 'nexus.sidebar.collapsed';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Application shell in StudentHub's AppShell language: a sidebar on the
 * sidebar surface (brand, sections with icon + label, the active one tinted
 * `bg-primary/10 text-primary`), content on the right. The sidebar folds to an
 * icon rail (with tooltips) to give terminals the width; the choice is kept.
 * Rows are desktop-sized (`--control-md`, 28 px) and the shell applies the
 * interface density setting (`data-density` on <html>).
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { view, setView } = useUi();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const density = useSettings((s) => s.settings?.uiDensity);
  // Tooltips show the current binding (re-rendered when it changes).
  useBindings();

  // Until the settings arrive <html> keeps the density of the last run (main.tsx).
  useEffect(() => {
    if (density) applyDensity(density);
  }, [density]);

  // Switching sections moves keyboard focus to the start of the content.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!main.current?.contains(document.activeElement)) main.current?.focus();
  }, [view]);

  const toggle = () => {
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSED_KEY, c ? '0' : '1');
      } catch {
        // Storage unavailable: the choice lasts for this session only.
      }
      return !c;
    });
  };

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-full bg-background">
        <aside
          className={cn(
            'flex shrink-0 flex-col border-r border-border bg-sidebar transition-[width] duration-(--motion-panel)',
            collapsed ? 'w-12' : 'w-60',
          )}
        >
          {/* Windows/Linux have no menu bar: «≡» opens the same menus (macOS
              keeps them in its menu bar). Folded, it takes the logo's place. */}
          <div
            className={cn(
              'flex h-(--header-height) shrink-0 items-center gap-2',
              collapsed ? 'justify-center' : isMac ? 'px-4' : 'pr-2 pl-4',
            )}
          >
            {!(collapsed && !isMac) && (
              <img src="/icon.png" alt="" className="size-6 shrink-0" draggable={false} />
            )}
            {!collapsed && (
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-sm font-semibold tracking-tight">Jafari Nexus</p>
                <p className="truncate text-xs text-muted-foreground">Infrastructure Management</p>
              </div>
            )}
            {!isMac && <MainMenu side={collapsed ? 'right' : 'bottom'} />}
          </div>

          <nav
            aria-label="Разделы"
            className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-1"
          >
            {SECTIONS.map((item) => {
              const { label, hint, icon: Icon } = META[item];
              const active = view === item;
              const chord = chordFor(`nav.${item}`);
              const button = (
                <button
                  key={item}
                  type="button"
                  aria-label={label}
                  aria-keyshortcuts={chord ? ariaChord(chord) : undefined}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setView(item)}
                  className={cn(
                    'flex shrink-0 items-center gap-2 rounded-lg text-sm font-medium transition-colors',
                    collapsed
                      ? 'size-(--control-lg) justify-center self-center'
                      : 'h-(--control-md) px-2',
                    active
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  <Icon className="size-4 shrink-0" aria-hidden />
                  {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{label}</span>}
                </button>
              );
              return (
                <Tooltip key={item}>
                  <TooltipTrigger asChild>{button}</TooltipTrigger>
                  <TooltipContent side="right">
                    {collapsed ? `${label} — ${hint}` : hint}
                    {chord && ` · ${formatChord(chord)}`}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </nav>

          <div className={cn('border-t border-border p-2', collapsed && 'flex justify-center')}>
            <button
              type="button"
              onClick={toggle}
              aria-label={collapsed ? 'Развернуть панель' : 'Свернуть панель'}
              title={collapsed ? 'Развернуть панель' : 'Свернуть панель'}
              className={cn(
                'flex items-center gap-2 rounded-lg text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
                collapsed ? 'size-(--control-lg) justify-center' : 'h-(--control-md) w-full px-2',
              )}
            >
              {collapsed ? (
                <PanelLeftOpen className="size-4" aria-hidden />
              ) : (
                <>
                  <PanelLeftClose className="size-4" aria-hidden />
                  <span>Свернуть</span>
                </>
              )}
            </button>
          </div>
        </aside>
        <main
          ref={main}
          tabIndex={-1}
          className="flex min-w-0 flex-1 flex-col bg-background focus:outline-none"
        >
          {children}
        </main>
      </div>
    </TooltipProvider>
  );
}
