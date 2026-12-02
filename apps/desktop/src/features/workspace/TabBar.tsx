import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  ArrowDownUp,
  Globe,
  MoreHorizontal,
  Pin,
  Plus,
  SquareTerminal,
  Star,
  X,
} from 'lucide-react';

import { confirmDestructive } from '../../app/confirm';
import {
  belowElement,
  openContextMenuFromKey,
  openContextMenuFromPointer,
  showContextMenu,
  type CtxItem,
} from '../../app/contextMenu';
import { SHORTCUT_LABELS, useBindings } from '../../app/shortcuts';
import {
  canMoveToNewWindow,
  carriesTab,
  draggedTab,
  droppedOutside,
  moveTabToNewWindow,
  moveTabToWindow,
  requestTab,
  TAB_DRAG_TYPE,
  tabDragData,
  useMainWindows,
  watchDragOut,
  windowMenuLabel,
} from '../../app/windows';
import { cn } from '../../shared/lib/utils';
import { MenuButton, type MenuEntry } from '../../components/Menu';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { dragRegion, useIntegratedChrome, useTitleBarDrag } from '../../layouts/windowChrome';
import { useLayout } from '../../stores/layout';
import { useProfiles } from '../../stores/profiles';
import { useSessions } from '../../stores/sessions';
import { toast } from '../../stores/toasts';
import { useUi } from '../../stores/ui';
import { useFiles, type SftpView } from '../../stores/files';
import { toggleLogging } from '../terminal/logging';
import { GROUP_COLORS } from '../connections/GroupDialog';
import { connectSftp, liveSessionsOf, openSftpTab } from '../files/openSftp';
import {
  isTerminal,
  leaves,
  tabPanes,
  type SftpTab,
  type TabState,
  type TerminalTab,
} from './layout';
import { tabTitle } from './titles';
import { WorkspaceMenu } from './WorkspaceMenu';

const STATE_DOT: Record<string, string> = {
  connected: 'bg-success',
  connecting: 'bg-warning',
  reconnecting: 'bg-warning',
  disconnected: 'bg-muted-foreground/50',
  error: 'bg-destructive',
  closing: 'bg-muted-foreground/50',
  idle: 'bg-muted-foreground/50',
};

/** Names for the tab colours (a native menu shows text, not swatches). */
const COLOR_NAMES: Record<string, string> = {
  '#ef4444': 'Красный',
  '#f59e0b': 'Оранжевый',
  '#34d399': 'Зелёный',
  '#22d3ee': 'Бирюзовый',
  '#38bdf8': 'Голубой',
  '#6366f1': 'Синий',
  '#a78bfa': 'Фиолетовый',
  '#f472b6': 'Розовый',
  '#cbd5e1': 'Серый',
};

/** Closes several tabs; asks first when that ends more than one tab's sessions. */
async function closeTabs(tabs: TabState[], title: string) {
  if (tabs.length > 1) {
    const ok = await confirmDestructive({
      title,
      message: 'Сессии в этих вкладках будут завершены. Закреплённые вкладки останутся.',
      action: 'Закрыть',
    }).catch((e: unknown) => {
      toast.error(describeError(e));
      return false;
    });
    if (!ok) return;
  }
  const { closeTab } = useLayout.getState();
  await Promise.all(tabs.map((t) => closeTab(t.id)));
}

type Store = ReturnType<typeof useLayout.getState>;

/**
 * The tab's context menu (right click, Shift+F10, the Menu key, the «…» button),
 * built from the current state when it opens.
 */
function tabMenu(tabId: string, startRename: (tabId: string) => void): CtxItem[] {
  const store = useLayout.getState();
  const { layout } = store;
  const index = layout.tabs.findIndex((t) => t.id === tabId);
  const tab = layout.tabs[index];
  if (!tab) return [];
  const closableOthers = layout.tabs.filter((t) => t.id !== tab.id && !t.pinned);
  const closableRight = layout.tabs.slice(index + 1).filter((t) => !t.pinned);

  return [
    { label: 'Переименовать', action: () => startRename(tab.id) },
    { label: tab.pinned ? 'Открепить' : 'Закрепить', action: () => store.togglePin(tab.id) },
    {
      label: 'Цвет',
      items: [null, ...GROUP_COLORS].map((c) => ({
        label: c ? (COLOR_NAMES[c] ?? c) : 'Без цвета',
        checked: tab.color === c,
        action: () => store.setTabColor(tab.id, c),
      })),
    },
    'separator',
    ...(tab.kind === 'sftp' ? sftpItems(store, tab) : terminalItems(store, tab)),
    'separator',
    { label: 'Закрыть', action: () => store.closeTab(tab.id) },
    closableOthers.length > 0 && {
      label: 'Закрыть другие',
      action: () => closeTabs(closableOthers, `Закрыть другие вкладки (${closableOthers.length})?`),
    },
    closableRight.length > 0 && {
      label: 'Закрыть вкладки справа',
      action: () => closeTabs(closableRight, `Закрыть вкладки справа (${closableRight.length})?`),
    },
  ];
}

function terminalItems(store: Store, tab: TerminalTab): CtxItem[] {
  const { layout } = store;
  const pane = layout.panes[tab.activePane];
  const spec = pane?.spec;
  const session = pane?.sessionId ? useSessions.getState().sessions[pane.sessionId] : undefined;
  const ssh = session?.kind.type === 'ssh' ? session : undefined;
  const targets = layout.tabs.filter((t): t is TerminalTab => isTerminal(t) && t.id !== tab.id);
  const canDuplicate =
    spec?.type === 'local' ||
    (spec?.type === 'ssh' && useProfiles.getState().profiles.some((p) => p.id === spec.profileId));
  return [
    canDuplicate && spec && { label: 'Дублировать', action: () => store.newTab(spec) },
    pane &&
      !pane.sessionId &&
      !store.starting[pane.id] && {
        label: spec?.type === 'ssh' ? 'Подключить' : 'Запустить',
        action: () => store.startPane(pane.id),
      },
    ssh &&
      (ssh.state === 'disconnected' || ssh.state === 'error') && {
        label: 'Переподключить',
        action: () => useSessions.getState().reconnect(ssh.id),
      },
    ssh?.state === 'connected' && {
      label: 'Открыть SFTP',
      action: () => openSftpTab({ sessionId: ssh.id }),
    },
    session && {
      label: session.logging ? 'Остановить запись лога' : 'Записывать лог сессии…',
      action: () => toggleLogging(session.id),
    },
    leaves(tab.root).length > 1 && {
      label: 'Активную панель — в новую вкладку',
      action: () => store.movePaneToNewTab(tab.activePane),
    },
    targets.length > 0 && {
      label: 'Активную панель — во вкладку',
      items: targets.map((o) => ({
        label: `«${tabTitle(layout, o)}»`,
        action: () => store.movePaneToTab(tab.activePane, o.id),
      })),
    },
    // Several windows (app/windows.ts): the sessions go along, still running.
    canMoveToNewWindow(tab.id) && {
      label: 'Переместить в новое окно',
      action: () => moveTabToNewWindow(tab.id),
    },
    ...moveToWindowItem(tab.id),
  ];
}

/** «Переместить в окно ▸ …» when other main windows are open. */
function moveToWindowItem(tabId: string): CtxItem[] {
  const { others } = useMainWindows.getState();
  if (others.length === 0) return [];
  return [
    {
      label: 'Переместить в окно',
      items: others.map((w) => ({
        label: windowMenuLabel(w, others),
        action: () => moveTabToWindow(tabId, w.label),
      })),
    },
  ];
}

function sftpItems(store: Store, tab: SftpTab): CtxItem[] {
  const view = useFiles.getState().views[tab.id];
  // The terminal pane running the SSH session this tab rides on.
  const host = tab.sessionId
    ? Object.values(store.layout.panes).find((p) => p.sessionId === tab.sessionId)
    : undefined;
  return [
    {
      label: 'Дублировать',
      action: () => void store.addSftpTab({ profileId: tab.profileId, sessionId: tab.sessionId }),
    },
    !tab.sessionId &&
      liveSessionsOf(tab.profileId).length === 0 && {
        label: 'Подключить',
        action: () => connectSftp(tab.profileId, tab.id),
      },
    view?.disconnected && {
      label: 'Переоткрыть SFTP',
      action: () => useFiles.getState().reopen(tab.id),
    },
    host && { label: 'Перейти к терминалу сервера', action: () => store.focusPane(host.id) },
  ];
}

/** The tab's status dot: its session's state, or for SFTP the channel's. */
function dotClass(tab: TabState, session: { state: string } | undefined, view?: SftpView): string {
  if (tab.kind === 'sftp') {
    if (view?.disconnected || view?.error) return 'bg-destructive';
    if (view?.browser) return 'bg-success';
    if (view?.opening) return 'bg-warning';
  }
  return session
    ? (STATE_DOT[session.state] ?? 'bg-muted-foreground/50')
    : 'bg-muted-foreground/50';
}

const TAB_KEYS = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];

/**
 * The session tabs. With the system title bar they head the terminals view
 * (`place="view"`); with the integrated one (ADR-0019) they are the window's
 * title row in every view (`place="titlebar"`, rendered by the shell) — one
 * of the two places renders, the other nothing.
 */
export function TabBar({ place = 'view' }: { place?: 'view' | 'titlebar' }) {
  const integrated = useIntegratedChrome();
  if ((place === 'titlebar') !== integrated) return null;
  return <TabStrip inTitleBar={place === 'titlebar'} />;
}

/** A tab or a new one is chosen: the terminals view shows it (the title row is in every view). */
function showTerminals() {
  const ui = useUi.getState();
  // Not a write when it is shown already: the macOS menu rebuilds on every change.
  if (ui.view !== 'terminals') ui.setView('terminals');
}

function TabStrip({ inTitleBar }: { inTitleBar: boolean }) {
  const layout = useLayout((s) => s.layout);
  const store = useLayout();
  const sessions = useSessions((s) => s.sessions);
  useSessions((s) => s.remoteTitles); // re-render on title changes
  const views = useFiles((s) => s.views);
  const profiles = useProfiles((s) => s.profiles);
  // In the title row the tabs stay on screen in other views: none is the
  // selected one there, since no tab's content is shown.
  const shown = useUi((s) => s.view === 'terminals');
  // Empty parts of the title row drag the window (tabs and buttons never do;
  // nothing does in full screen).
  const drag = dragRegion(useTitleBarDrag());
  // Tooltips show the current shortcut bindings.
  useBindings();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [shells, setShells] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    api.shellsList().then(setShells, () => setShells([]));
  }, []);
  // Ctrl+Shift+R renames the active tab.
  useEffect(
    () =>
      useUi.subscribe((s, prev) => {
        const active = useLayout.getState().layout.activeTab;
        if (s.renameRequest !== prev.renameRequest && active) setRenaming(active);
      }),
    [],
  );

  const favorites = profiles.filter((p) => p.favorite);
  const newTabItems = (): MenuEntry[] => [
    { heading: 'Локальный терминал' },
    ...shells.map((s) => ({
      label: s.name,
      icon: <SquareTerminal size={13} />,
      onSelect: () => {
        showTerminals();
        void store.newTab({ type: 'local', shellId: s.id });
      },
    })),
    ...(favorites.length
      ? [
          'separator' as const,
          { heading: 'Избранные серверы' },
          ...favorites.map((p) => ({
            label: p.name,
            hint: `${p.username}@${p.host}`,
            icon: <Star size={13} />,
            onSelect: () => {
              showTerminals();
              void store.newTab({ type: 'ssh', profileId: p.id });
            },
          })),
        ]
      : []),
    'separator',
    {
      label: 'Все серверы…',
      icon: <Globe size={13} />,
      onSelect: () => useUi.getState().setView('servers'),
    },
  ];

  const menuFor = (tabId: string) => () => tabMenu(tabId, setRenaming);
  // While one of our tabs is dragged: did the pointer leave the window?
  const dragOut = useRef<ReturnType<typeof watchDragOut> | null>(null);
  useEffect(() => () => dragOut.current?.stop(), []);
  /** A tab of another Jafari Terminal window is dragged over this tab bar: accept it. */
  const acceptForeign = (e: DragEvent) => {
    if (dragging || !carriesTab(e.dataTransfer)) return false;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    return true;
  };
  /** A tab of another window dropped here, at `index` (the end by default). */
  const dropForeign = (e: DragEvent, index?: number) => {
    const from = draggedTab(e.dataTransfer);
    if (!from) return false;
    e.preventDefault();
    void requestTab(from, index);
    return true;
  };

  return (
    <div
      className={
        inTitleBar
          ? 'flex h-full min-w-0 flex-1 items-center gap-1 px-1.5'
          : 'flex h-(--bar-height) shrink-0 items-center gap-1 border-b border-border bg-sidebar px-1.5'
      }
      {...drag}
    >
      <div
        role="tablist"
        aria-label="Вкладки"
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [&::-webkit-scrollbar]:hidden"
        // A tab from another window dropped past the last tab goes to the end.
        onDragOver={(e) => {
          if (e.target === e.currentTarget) acceptForeign(e);
        }}
        onDrop={(e) => {
          if (e.target === e.currentTarget && !dragging) dropForeign(e);
        }}
        {...drag}
      >
        {layout.tabs.map((tab, index) => {
          const current = tab.id === layout.activeTab;
          const active = current && shown;
          const pane = isTerminal(tab) ? layout.panes[tab.activePane] : undefined;
          const sid = tab.kind === 'sftp' ? tab.sessionId : pane?.sessionId;
          const session = sid ? sessions[sid] : undefined;
          const title = tabTitle(layout, tab);
          const ids = tabPanes(tab);
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={active}
              aria-label={title}
              tabIndex={current ? 0 : -1}
              draggable={renaming !== tab.id}
              onDragStart={(e) => {
                setDragging(tab.id);
                e.dataTransfer.effectAllowed = 'move';
                // Our own type: other Jafari Terminal windows take the tab, other apps
                // ignore it (no text of it lands in an editor).
                e.dataTransfer.setData(TAB_DRAG_TYPE, tabDragData(tab.id));
                dragOut.current?.stop();
                dragOut.current = watchDragOut();
              }}
              onDragOver={(e) => {
                if (dragging) e.preventDefault();
                else acceptForeign(e);
              }}
              onDrop={(e) => {
                if (!dragging) {
                  dropForeign(e, index);
                  return;
                }
                e.preventDefault();
                store.moveTab(dragging, index);
                setDragging(null);
              }}
              onDragEnd={(e) => {
                const left = dragOut.current?.left() ?? false;
                dragOut.current?.stop();
                dragOut.current = null;
                setDragging(null);
                // Nothing took it and it ended outside: a window of its own,
                // under the pointer. Dropped on another Jafari Terminal tab bar, that
                // window asks for it instead (dropEffect is then «move»).
                if (
                  e.dataTransfer.dropEffect === 'none' &&
                  droppedOutside(e, left) &&
                  canMoveToNewWindow(tab.id)
                )
                  void moveTabToNewWindow(tab.id, { atCursor: true });
              }}
              onClick={() => {
                showTerminals();
                store.activateTab(tab.id);
              }}
              onDoubleClick={() => setRenaming(tab.id)}
              onAuxClick={(e) => e.button === 1 && !tab.pinned && void store.closeTab(tab.id)}
              onContextMenu={(e) => openContextMenuFromPointer(e, menuFor(tab.id))}
              onKeyDown={(e) => {
                // Keys typed into the rename field are not tab navigation.
                if (e.target !== e.currentTarget) return;
                if (openContextMenuFromKey(e, menuFor(tab.id), e.currentTarget)) return;
                if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
                // WAI-ARIA tabs, manual activation: arrows move focus, Enter/Space
                // activates (activating moves focus into the terminal).
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  showTerminals();
                  store.activateTab(tab.id);
                  return;
                }
                if (!TAB_KEYS.includes(e.key)) return;
                e.preventDefault();
                const n = layout.tabs.length;
                const next =
                  e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? n - 1
                      : (index + (e.key === 'ArrowRight' ? 1 : -1) + n) % n;
                const tabs =
                  e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]');
                tabs?.[next]?.focus();
              }}
              className={cn(
                'group relative flex h-(--control-md) max-w-60 min-w-0 shrink-0 cursor-default items-center gap-1.5 rounded-lg px-2 text-sm font-medium transition-colors',
                active
                  ? 'bg-card text-foreground shadow-sm ring-1 ring-foreground/10'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                dragging === tab.id && 'opacity-50',
              )}
            >
              {tab.color && (
                <span
                  className="absolute right-2.5 bottom-0 left-2.5 h-0.5 rounded-t-full"
                  style={{ background: tab.color }}
                />
              )}
              {tab.pinned && (
                <Pin size={11} className="shrink-0 text-primary" aria-label="Закреплена" />
              )}
              {tab.kind === 'sftp' ? (
                <ArrowDownUp size={14} className="shrink-0 text-primary" aria-hidden />
              ) : pane?.spec.type === 'ssh' ? (
                <Globe size={14} className="shrink-0 text-primary" aria-hidden />
              ) : (
                <SquareTerminal size={14} className="shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span
                className={`size-1.5 shrink-0 rounded-full ${dotClass(tab, session, views[tab.id])}`}
              />
              {renaming === tab.id ? (
                <RenameInput
                  initial={tab.title ?? title}
                  onDone={(value) => {
                    if (value !== null) store.renameTab(tab.id, value);
                    setRenaming(null);
                  }}
                />
              ) : (
                <span className="truncate" title={title}>
                  {title}
                </span>
              )}
              {ids.some((p) => {
                const paneSession = layout.panes[p]?.sessionId;
                return paneSession ? !!sessions[paneSession]?.logging : false;
              }) && (
                <span
                  role="img"
                  aria-label="Идёт запись лога"
                  title="Идёт запись лога"
                  className="rounded-sm bg-destructive/15 px-1 text-xs font-semibold text-destructive"
                >
                  REC
                </span>
              )}
              {ids.length > 1 && (
                <span className="rounded-sm bg-muted px-1 text-xs text-muted-foreground tabular-nums">
                  {ids.length}
                </span>
              )}
              {/* Both buttons are for the mouse; the keyboard has Shift+F10 / the Menu key. */}
              <button
                type="button"
                tabIndex={-1}
                aria-label={`Меню вкладки «${title}»`}
                aria-haspopup="menu"
                title={`Меню вкладки «${title}»`}
                onClick={(e) => {
                  e.stopPropagation();
                  void showContextMenu(menuFor(tab.id)(), belowElement(e.currentTarget));
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                className="rounded-md p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-accent hover:text-foreground"
              >
                <MoreHorizontal size={12} />
              </button>
              {!tab.pinned && (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`Закрыть «${title}»`}
                  title={
                    SHORTCUT_LABELS.closePane === '—'
                      ? 'Закрыть'
                      : `Закрыть (${SHORTCUT_LABELS.closePane} — панель)`
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    void store.closeTab(tab.id);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  className={cn(
                    'rounded-md p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground',
                    // Always visible on the active tab, on hover elsewhere.
                    active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
                  )}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-1" {...drag}>
        <MenuButton
          label={`Новая вкладка (${SHORTCUT_LABELS.newTerminal} — терминал по умолчанию)`}
          items={newTabItems}
          align="right"
          className="flex size-(--control-sm) items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted"
        >
          <Plus size={16} />
        </MenuButton>
        <WorkspaceMenu />
      </div>
    </div>
  );
}

function RenameInput({
  initial,
  onDone,
}: {
  initial: string;
  onDone: (value: string | null) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      aria-label="Название вкладки"
      value={value}
      maxLength={64}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') onDone(value);
        if (e.key === 'Escape') onDone(null);
      }}
      onBlur={() => onDone(value)}
      className="h-6 w-36 rounded-md border border-primary bg-muted px-1 text-sm text-foreground focus:outline-none"
    />
  );
}
