import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { onPaneRequest, requestedPane } from '../app/auxWindows';
import { isMac } from '../app/platform';
import { ListSkeleton } from '../components/ListSkeleton';
import { Toasts } from '../components/Toasts';
import {
  isSettingsPane,
  paneLabel,
  SETTINGS_PANES,
  SettingsPane,
  type SettingsPaneId,
} from '../features/settings/panes';
import { useShortcuts } from '../features/shortcuts/store';
import { onCoreEvent } from '../ipc/events';
import { describeError } from '../ipc/errors';
import { cn } from '../shared/lib/utils';
import { useProfiles } from '../stores/profiles';
import { toast } from '../stores/toasts';
import { setWindowTitle, useAuxWindowShell } from './auxShell';

/** localStorage: the pane shown last (Apple HIG: reopen on the most recently viewed pane). */
export const SETTINGS_PANE_KEY = 'jafari-terminal.settings.pane';

function storedPane(): SettingsPaneId {
  try {
    const v = localStorage.getItem(SETTINGS_PANE_KEY);
    if (isSettingsPane(v)) return v;
  } catch {
    // Storage unavailable: the first pane.
  }
  return 'general';
}

function storePane(pane: SettingsPaneId) {
  try {
    localStorage.setItem(SETTINGS_PANE_KEY, pane);
  } catch {
    // Storage unavailable: the choice lasts while the window is open.
  }
}

/** The window opened for a pane (`openAuxWindow('settings', pane)`), else the last one. */
function initialPane(): SettingsPaneId {
  const asked = requestedPane();
  return isSettingsPane(asked) ? asked : storedPane();
}

/** A pane someone asked for: kept as the last one; the hotkeys row takes the focus. */
function paneAsked(pane: SettingsPaneId) {
  storePane(pane);
  if (pane === 'hotkeys') useShortcuts.setState({ revealHotkeys: true });
}

/**
 * The Settings window (task 18). Panes: Общие, Вид, Терминал, Клавиши,
 * Безопасность, Журналы; every change applies at once and reaches the main
 * window through the core's `settingsChanged`.
 *
 * - macOS (HIG «Settings»): a fixed toolbar of panes, icon over label; the
 *   window title is the pane's name; minimize and zoom are dimmed (core).
 * - Windows / Linux: the panes listed on the left, the pane's title on top of
 *   its content. Groups are cards (Windows) or boxed lists (GNOME).
 *
 * The last pane is remembered. Asked for a pane (Справка → Сочетания клавиш
 * → «Изменить сочетания…» asks for `hotkeys`), it shows it; for `hotkeys` the
 * first row also takes the focus.
 */
export function SettingsWindow() {
  const settings = useAuxWindowShell();
  const [pane, setPane] = useState<SettingsPaneId>(initialPane);
  const content = useRef<HTMLDivElement>(null);
  const first = useRef(true);

  const show = useCallback((next: SettingsPaneId) => {
    setPane(next);
    storePane(next);
  }, []);

  useEffect(() => {
    // Opened for a pane: it is on screen already (`initialPane`).
    const asked = requestedPane();
    if (isSettingsPane(asked)) paneAsked(asked);
    const stopPanes = onPaneRequest((p) => {
      if (!isSettingsPane(p)) return;
      show(p);
      paneAsked(p);
    });
    // The lists here change from the main window too (a key trusted while
    // connecting, the vault unlocked from a prompt) and after our own deletes.
    const fail = (e: unknown) => toast.error(describeError(e));
    const stopEvents = onCoreEvent((event) => {
      if (event.type === 'knownHostsChanged') useProfiles.getState().loadKnownHosts().catch(fail);
      if (event.type === 'secretsChanged') useProfiles.getState().loadSecrets().catch(fail);
    });
    return () => {
      stopPanes();
      void stopEvents.then((f) => f()).catch(() => {});
    };
  }, [show]);

  // macOS names the window after the pane; elsewhere it stays «Настройки».
  useEffect(() => {
    if (isMac) setWindowTitle(paneLabel(pane));
  }, [pane]);

  // A new pane starts at its top.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    content.current?.scrollTo?.({ top: 0 });
  }, [pane]);

  const label = paneLabel(pane);
  return (
    <div className={cn('flex h-full min-h-0 bg-background', isMac ? 'flex-col' : 'flex-row')}>
      <PaneSwitcher pane={pane} onSelect={(p) => show(p)} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* The pane's name stays put over its content; macOS shows it in the title bar. */}
        {!isMac && (
          <header className="flex h-(--h-lg) shrink-0 items-center border-b border-border px-5">
            <h1 className="min-w-0 truncate text-lg font-semibold">{label}</h1>
          </header>
        )}
        {/* The one scroll container: vertical only, nothing in a pane is wider than it. */}
        <div
          ref={content}
          id="settings-pane"
          role="tabpanel"
          aria-labelledby={`settings-tab-${pane}`}
          tabIndex={-1}
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto focus:outline-none"
        >
          <div
            className={cn(
              'flex flex-col gap-6 p-4 pb-6',
              isMac ? 'mx-auto max-w-2xl' : 'max-w-2xl',
            )}
          >
            {settings ? <SettingsPane id={pane} settings={settings} /> : <ListSkeleton rows={3} />}
          </div>
        </div>
      </div>
      <Toasts />
    </div>
  );
}

/**
 * The panes as tabs: a toolbar across the top on macOS (icon over label), a
 * list on the left elsewhere. Arrow keys move between them, Home/End jump.
 */
function PaneSwitcher({
  pane,
  onSelect,
}: {
  pane: SettingsPaneId;
  onSelect: (pane: SettingsPaneId) => void;
}) {
  const vertical = !isMac;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = SETTINGS_PANES.findIndex((p) => p.id === pane);
    const n = SETTINGS_PANES.length;
    const step: Record<string, number> = vertical
      ? { ArrowDown: 1, ArrowUp: -1 }
      : { ArrowRight: 1, ArrowLeft: -1 };
    let next: number | null = null;
    if (e.key in step) next = (i + step[e.key]! + n) % n;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    if (next === null) return;
    e.preventDefault();
    const id = SETTINGS_PANES[next]!.id;
    onSelect(id);
    e.currentTarget.querySelector<HTMLElement>(`#settings-tab-${id}`)?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label="Разделы настроек"
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      onKeyDown={onKeyDown}
      className={cn(
        'flex shrink-0 bg-sidebar',
        vertical
          ? 'w-52 flex-col gap-1 border-r border-border p-2'
          : 'justify-center gap-1 border-b border-border px-3 py-2',
      )}
    >
      {SETTINGS_PANES.map(({ id, label, icon: Icon }) => {
        const active = id === pane;
        return (
          <button
            key={id}
            id={`settings-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls="settings-pane"
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(id)}
            className={cn(
              'font-medium transition-colors',
              vertical
                ? 'flex h-(--h-md) shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm'
                : 'flex min-w-16 flex-col items-center gap-1 rounded-md px-2 py-1 text-xs',
              active
                ? vertical
                  ? 'bg-primary/10 text-primary'
                  : 'bg-foreground/10 text-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            <Icon
              aria-hidden
              className={cn(
                'shrink-0',
                vertical ? 'size-4' : 'size-5',
                !vertical && active && 'text-primary',
              )}
            />
            <span className={cn(vertical && 'min-w-0 flex-1 truncate')}>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
