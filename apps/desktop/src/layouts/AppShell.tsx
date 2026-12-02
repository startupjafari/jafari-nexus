import { useEffect, useRef, useState, type ReactNode } from 'react';

import { applyDensity } from '../app/appearance';
import { OS } from '../app/platform';
import { Rail } from '../features/sidebar/Rail';
import { Sidebar } from '../features/sidebar/Sidebar';
import { readWidth, Splitter, writeWidth } from '../features/sidebar/Splitter';
import { TabBar } from '../features/workspace/TabBar';
import { cn } from '../shared/lib/utils';
import { TooltipProvider } from '../shared/ui/tooltip';
import { useSettings } from '../stores/settings';
import { useUi } from '../stores/ui';
import { StatusBar } from './StatusBar';
import { SidebarTitleBand, TitleBar } from './TitleBar';
import {
  startWindowChrome,
  titleBarPlan,
  useIntegratedChrome,
  useWindowChrome,
  useWindowFrame,
} from './windowChrome';

const WIDTH_KEY = 'jafari-terminal.sidebar.width';
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 360;
const SIDEBAR_DEFAULT = 240;

/**
 * Narrower than this, the sidebar folds to its rail by itself (Windows
 * NavigationView: compact mode at 641–1007 px of window width).
 */
export const NARROW_QUERY = '(max-width: 1007px)';

/** Keeps `useUi().narrow` in step with the window width. */
function useNarrowWindow() {
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(NARROW_QUERY);
    const apply = () =>
      useUi.setState((s) => ({
        narrow: mq.matches,
        sidebarOverlay: mq.matches ? s.sidebarOverlay : false,
      }));
    apply();
    mq.addEventListener?.('change', apply);
    return () => mq.removeEventListener?.('change', apply);
  }, []);
}

/**
 * The window: the sidebar (a source list of servers, groups, tunnels and
 * recent connections — features/sidebar) on the left, the main area on the
 * right, the status bar along the bottom. The sidebar is resizable (200–360
 * px, remembered), folds to a rail on request (Вид → Скрыть/показать боковую
 * панель) and on its own when the window is narrower than 1008 px; there the
 * rail's button opens it over the content until a row is picked, Esc or a
 * click elsewhere. The shell also applies the interface density setting
 * (`data-density` on <html>).
 *
 * With the integrated title bar (ADR-0019, `windowChrome.ts`) the session
 * tabs move up into the window's title row: beside the full sidebar (which
 * then starts with a band for macOS's traffic lights or GNOME's left-hand
 * buttons), or across the window above the rail. With the system title bar
 * the tabs stay in the terminals view, as before.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const view = useUi((s) => s.view);
  const hidden = useUi((s) => s.sidebarHidden);
  const narrow = useUi((s) => s.narrow);
  const overlay = useUi((s) => s.sidebarOverlay);
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const [width, setWidth] = useState(() =>
    readWidth(WIDTH_KEY, SIDEBAR_DEFAULT, SIDEBAR_MIN, SIDEBAR_MAX),
  );
  const density = useSettings((s) => s.settings?.uiDensity);
  const integrated = useIntegratedChrome();
  const controls = useWindowChrome((s) => s.controls);
  const frame = useWindowFrame(integrated);
  useNarrowWindow();
  useEffect(() => startWindowChrome(), []);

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

  const rail = narrow || hidden;
  const closeOverlay = () => useUi.getState().setSidebarOverlay(false);
  const plan = titleBarPlan({ os: OS, integrated, rail, frame, controls });
  const titleBar = plan.place !== 'none' && (
    <TitleBar os={OS} plan={plan} frame={frame}>
      <TabBar place="titlebar" />
    </TitleBar>
  );
  const content = (
    <main
      ref={main}
      tabIndex={-1}
      className={cn(
        'flex min-w-0 flex-1 flex-col bg-background focus:outline-none',
        plan.place === 'main' && 'min-h-0',
      )}
    >
      {children}
    </main>
  );

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-full flex-col bg-background">
        {plan.place === 'full' && titleBar}
        <div className="relative flex min-h-0 flex-1">
          {rail ? (
            <aside
              aria-label="Боковая панель"
              className="w-12 shrink-0 border-r border-border bg-sidebar"
            >
              <Rail />
            </aside>
          ) : (
            <aside
              aria-label="Боковая панель"
              className={cn(
                'relative shrink-0 border-r border-border bg-sidebar',
                plan.band && 'flex flex-col',
              )}
              style={{ width }}
            >
              {plan.band ? (
                <>
                  <SidebarTitleBand os={OS} band={plan.band} drag={plan.drag} frame={frame} />
                  <div className="min-h-0 flex-1">
                    <Sidebar />
                  </div>
                </>
              ) : (
                <Sidebar />
              )}
              <Splitter
                label="Ширина боковой панели"
                value={width}
                min={SIDEBAR_MIN}
                max={SIDEBAR_MAX}
                fallback={SIDEBAR_DEFAULT}
                grow={1}
                onChange={setWidth}
                onCommit={(w) => writeWidth(WIDTH_KEY, w)}
                className="-right-1"
              />
            </aside>
          )}
          {rail && narrow && overlay && (
            <>
              {/* Light dismiss: a click outside closes it (no dimming, as NavigationView). */}
              <div aria-hidden className="absolute inset-0 z-30" onMouseDown={closeOverlay} />
              <aside
                aria-label="Боковая панель"
                className="absolute inset-y-0 left-0 z-40 border-r border-border bg-sidebar shadow-(--shadow-float)"
                style={{ width: SIDEBAR_DEFAULT + 16 }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !e.defaultPrevented) {
                    e.preventDefault();
                    closeOverlay();
                  }
                }}
              >
                <Sidebar autoFocusFilter />
              </aside>
            </>
          )}
          {plan.place === 'main' ? (
            <div className="flex min-w-0 flex-1 flex-col">
              {titleBar}
              {content}
            </div>
          ) : (
            content
          )}
        </div>
        <StatusBar />
        {/* Linux: an undecorated GTK window has no border or shadow of its own. */}
        {plan.outline && (
          <div
            aria-hidden
            data-slot="window-outline"
            className="pointer-events-none fixed inset-0 z-60 border border-border"
          />
        )}
      </div>
    </TooltipProvider>
  );
}
