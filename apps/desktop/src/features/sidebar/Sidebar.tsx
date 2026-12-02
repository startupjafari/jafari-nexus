import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { PanelLeftClose, Search } from 'lucide-react';
import type { TunnelState } from '@jafari-terminal/shared-types';

import { runAction } from '../../app/actions';
import type { CtxItem } from '../../app/contextMenu';
import { formatChord, isMac } from '../../app/platform';
import { chordFor, useBindings } from '../../app/shortcuts';
import { MainMenu } from '../../components/MainMenu';
import { describeError } from '../../ipc/errors';
import { dragRegion, useIntegratedChrome } from '../../layouts/windowChrome';
import { Input } from '../../shared/ui/input';
import { useGroups } from '../../stores/groups';
import { useProfiles } from '../../stores/profiles';
import { useSessions } from '../../stores/sessions';
import { toast } from '../../stores/toasts';
import { useTunnels } from '../../stores/tunnels';
import { ALL_SERVERS, useUi, type ServersScope, type View } from '../../stores/ui';
import {
  connectServer,
  groupMenu,
  moveServers,
  removeGroup,
  removeServers,
  removeTunnel,
  reorderGroup,
  serverMenu,
  startTunnel,
  tunnelActive,
  tunnelMenu,
  useServerSessionStates,
} from '../connections/commands';
import { editGroup, editProfile, editTunnel } from '../connections/editors';
import { recentConnections, useHistory } from '../connections/history';
import { clearHistory } from '../connections/HistoryPanel';
import { serversIn } from '../servers/scope';
import { SidebarTree, type SelectHow } from './SidebarTree';
import { buildTree, groupKey, rowProfile, sectionKey, type SidebarRow } from './tree';

const COLLAPSED_KEY = 'jafari-terminal.sidebar.closedNodes';
const RECENT_LIMIT = 5;

const fail = (e: unknown) => toast.error(describeError(e));

function readClosed(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeClosed(keys: ReadonlySet<string>) {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...keys]));
  } catch {
    // Storage unavailable: folders stay as they are for this run only.
  }
}

/** The row standing for what the main area shows. */
function currentKey(view: View, scope: ServersScope): string | null {
  switch (view) {
    case 'terminals':
      return 'nav:terminals';
    case 'servers':
      if (scope.type === 'favorites') return sectionKey('favorites');
      if (scope.type === 'group') return groupKey(scope.id);
      return 'nav:servers';
    case 'tunnels':
      return sectionKey('tunnels');
    case 'history':
      return sectionKey('recent');
    default:
      return null;
  }
}

/** What a row opens in the main area, if anything. */
function destination(row: SidebarRow): { view: View; scope?: ServersScope } | null {
  const n = row.node;
  switch (n.kind) {
    case 'nav':
      return n.target === 'servers' ? { view: 'servers', scope: ALL_SERVERS } : { view: n.target };
    case 'group':
      return { view: 'servers', scope: { type: 'group', id: n.group.id } };
    case 'section':
      switch (n.section) {
        case 'favorites':
          return { view: 'servers', scope: { type: 'favorites' } };
        case 'groups':
          return { view: 'servers', scope: ALL_SERVERS };
        case 'tunnels':
          return { view: 'tunnels' };
        case 'recent':
          return { view: 'history' };
      }
      return null;
    default:
      return null;
  }
}

function go(to: { view: View; scope?: ServersScope }) {
  const ui = useUi.getState();
  if (to.view === 'servers') ui.openServers(to.scope);
  else ui.setView(to.view);
  // Narrow window: the sidebar over the content steps aside.
  ui.setSidebarOverlay(false);
}

/** A server picked in the sidebar is the servers view's selection too. */
function pickServer(id: string) {
  const ui = useUi.getState();
  const inScope = serversIn(useProfiles.getState().profiles, ui.serversScope).some(
    (p) => p.id === id,
  );
  if (!inScope && ui.view === 'servers') useUi.setState({ serversScope: ALL_SERVERS });
  ui.selectServers([id], id);
}

/**
 * The window's sidebar: a source list of objects (Apple HIG «Sidebars»).
 * Header (the «≡» menu on Windows/Linux), a filter for servers and tunnels,
 * then the tree. A click opens what a row stands for (a group lists its
 * servers, Туннели the tunnels…); a server is only selected — the inspector
 * shows it when the servers view is open — and connects on Enter or a double
 * click. Folders stay open or closed between runs.
 */
export function Sidebar({ autoFocusFilter = false }: { autoFocusFilter?: boolean }) {
  const profiles = useProfiles((s) => s.profiles);
  const groups = useGroups((s) => s.groups);
  const tunnels = useTunnels((s) => s.tunnels);
  const statuses = useTunnels((s) => s.statuses);
  const history = useHistory((s) => s.rows);
  const view = useUi((s) => s.view);
  const scope = useUi((s) => s.serversScope);
  const sessionStates = useServerSessionStates();
  const [filter, setFilter] = useState('');
  const [closed, setClosed] = useState(readClosed);
  const [selected, setSelected] = useState<string | null>(null);
  const treeBox = useRef<HTMLDivElement>(null);
  // Integrated title bar (ADR-0019): the header's empty parts drag the window too.
  const integrated = useIntegratedChrome();
  const drag = dragRegion(integrated);
  useBindings();

  useEffect(() => {
    useTunnels.getState().load().catch(fail);
  }, []);
  // History changes when a connection starts or ends: reload НЕДАВНИЕ then.
  const sshKey = useSessions((s) =>
    Object.values(s.sessions)
      .filter((x) => x.kind.type === 'ssh')
      .map((x) => `${x.id}:${x.state === 'connected' ? 1 : 0}`)
      .sort()
      .join(),
  );
  useEffect(() => {
    useHistory
      .getState()
      .load()
      .catch(() => {
        // НЕДАВНИЕ is a convenience: the history view reports its own errors.
      });
  }, [sshKey]);

  const tunnelStates = useMemo(() => {
    const out: Record<string, TunnelState> = {};
    for (const [id, s] of Object.entries(statuses)) out[id] = s.state;
    return out;
  }, [statuses]);
  const recent = useMemo(
    () => recentConnections(history ?? [], profiles, RECENT_LIMIT),
    [history, profiles],
  );
  const rows = useMemo(
    () =>
      buildTree({
        profiles,
        groups,
        tunnels,
        recent,
        sessionStates,
        tunnelStates,
        collapsed: closed,
        filter,
      }),
    [profiles, groups, tunnels, recent, sessionStates, tunnelStates, closed, filter],
  );

  const toggle = (row: SidebarRow, expanded: boolean) =>
    setClosed((old) => {
      const next = new Set(old);
      if (expanded) next.delete(row.key);
      else next.add(row.key);
      writeClosed(next);
      return next;
    });

  const setAllGroups = (expanded: boolean) =>
    setClosed((old) => {
      const next = new Set(old);
      for (const g of groups) {
        if (expanded) next.delete(groupKey(g.id));
        else next.add(groupKey(g.id));
      }
      writeClosed(next);
      return next;
    });

  const select = (row: SidebarRow, how: SelectHow) => {
    setSelected(row.key);
    const p = rowProfile(row);
    if (p) return pickServer(p.id);
    if (row.node.kind === 'tunnel') return useUi.getState().selectTunnel(row.node.tunnel.id);
    const to = destination(row);
    if (!to) return;
    // Arrows only follow within the view already shown (a group's servers
    // while the servers are listed); a click goes there.
    if (how === 'click' || to.view === useUi.getState().view) go(to);
  };

  const activate = (row: SidebarRow) => {
    const p = rowProfile(row);
    if (p) {
      useUi.getState().setSidebarOverlay(false);
      void connectServer(p.id);
      return;
    }
    if (row.node.kind === 'tunnel') {
      const t = row.node.tunnel;
      useUi.getState().selectTunnel(t.id);
      if (!tunnelActive(t.id)) void startTunnel(t);
      else go({ view: 'tunnels' });
      return;
    }
    const to = destination(row);
    if (to) go(to);
  };

  const remove = (row: SidebarRow) => {
    const n = row.node;
    if (n.kind === 'server') void removeServers([n.profile]);
    else if (n.kind === 'group') void removeGroup(n.group);
    else if (n.kind === 'tunnel') void removeTunnel(n.tunnel);
  };

  const menu = (row: SidebarRow | null): CtxItem[] => {
    const create: CtxItem[] = [
      { label: 'Добавить сервер…', action: () => editProfile('new') },
      { label: 'Новая группа…', action: () => editGroup('new') },
    ];
    if (!row) return [...create, { label: 'Новый туннель…', action: () => editTunnel('new') }];
    const n = row.node;
    const open = () => {
      const to = destination(row);
      if (to) go(to);
    };
    switch (n.kind) {
      case 'nav':
        return n.target === 'terminals'
          ? [{ label: 'Новый терминал', action: () => runAction({ type: 'newTerminal' }) }]
          : [{ label: 'Открыть', action: open }, 'separator', ...create];
      case 'server':
      case 'recent':
        return serverMenu(n.profile);
      case 'tunnel':
        return tunnelMenu(n.tunnel);
      case 'group':
        return groupMenu(n.group, open);
      case 'section':
        switch (n.section) {
          case 'favorites':
            return [{ label: 'Открыть', action: open }];
          case 'groups':
            return [
              { label: 'Новая группа…', action: () => editGroup('new') },
              { label: 'Добавить сервер…', action: () => editProfile('new') },
              groups.length > 0 && 'separator',
              groups.length > 0 && {
                label: 'Развернуть все группы',
                action: () => setAllGroups(true),
              },
              groups.length > 0 && {
                label: 'Свернуть все группы',
                action: () => setAllGroups(false),
              },
            ];
          case 'tunnels':
            return [
              { label: 'Открыть', action: open },
              { label: 'Новый туннель…', action: () => editTunnel('new') },
            ];
          case 'recent':
            return [
              { label: 'Открыть историю', action: open },
              'separator',
              { label: 'Очистить историю…', action: () => clearHistory() },
            ];
        }
    }
    return [];
  };

  const moveGroup = (id: string, target: string, place: 'before' | 'after') => {
    const rest = groups.map((g) => g.id).filter((g) => g !== id);
    const at = rest.indexOf(target);
    if (at >= 0) void reorderGroup(id, at + (place === 'after' ? 1 : 0));
  };

  const focusTree = () => treeBox.current?.querySelector<HTMLElement>('[role="tree"]')?.focus();

  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && filter) {
      e.preventDefault();
      e.stopPropagation();
      setFilter('');
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault();
      focusTree();
      // After the focus (which picks the current place): the first match.
      const first = rows.find((r) => r.node.kind !== 'section') ?? rows[0];
      if (first) select(first, 'move');
    }
  };

  const hide = chordFor('toggleSidebar');
  const hideLabel = `Скрыть боковую панель${hide ? ` (${formatChord(hide)})` : ''}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Windows/Linux have no menu bar: «≡» opens the same menus (macOS keeps them in its menu bar). */}
      <div
        className={`flex h-(--header-height) shrink-0 items-center gap-2 pr-2 pl-3${integrated ? ' select-none' : ''}`}
        {...drag}
      >
        <img src="/icon.png" alt="" className="size-5 shrink-0" draggable={false} {...drag} />
        <p className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight" {...drag}>
          Jafari Terminal
        </p>
        {!isMac && <MainMenu />}
        <button
          type="button"
          aria-label="Скрыть боковую панель"
          title={hideLabel}
          onClick={() => useUi.getState().toggleSidebar()}
          className="flex size-(--control-md) shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <PanelLeftClose className="size-4" aria-hidden />
        </button>
      </div>
      <div className="relative shrink-0 px-2 pb-2">
        <Search
          className="pointer-events-none absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          size="md"
          autoFocus={autoFocusFilter}
          aria-label="Фильтр серверов и туннелей"
          placeholder="Фильтр"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={onFilterKey}
          className="rounded-md pl-7"
        />
      </div>
      <div ref={treeBox} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <SidebarTree
          label="Серверы и туннели"
          rows={rows}
          selected={selected}
          current={filter ? null : currentKey(view, scope)}
          onSelect={select}
          onActivate={activate}
          onToggle={toggle}
          menu={menu}
          onDelete={remove}
          onMoveServers={(ids, groupId) => void moveServers(ids, groupId)}
          onMoveGroup={moveGroup}
          empty={
            <p className="px-2 py-4 text-center text-sm text-muted-foreground">Ничего не найдено</p>
          }
        />
      </div>
    </div>
  );
}
