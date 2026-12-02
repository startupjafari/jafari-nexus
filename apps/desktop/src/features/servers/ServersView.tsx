import { useEffect, useMemo, useState } from 'react';
import { FileInput, PanelRight, Plus, Search, Server, Star } from 'lucide-react';
import type { ConnectionGroup, SessionState, SshProfile } from '@jafari-terminal/shared-types';

import type { CtxItem } from '../../app/contextMenu';
import { chordLabel, useBindings } from '../../app/shortcuts';
import { Button, IconButton } from '../../components/Button';
import { DataTable, type DataTableColumn } from '../../components/DataTable';
import { GroupIcon } from '../../components/GroupIcon';
import { ListSkeleton } from '../../components/ListSkeleton';
import { PageHeader } from '../../components/PageHeader';
import { cn } from '../../shared/lib/utils';
import { EmptyState } from '../../shared/ui/empty-state';
import { Input } from '../../shared/ui/input';
import { useGroups } from '../../stores/groups';
import { useProfiles } from '../../stores/profiles';
import { ALL_SERVERS, useUi } from '../../stores/ui';
import {
  connectServer,
  removeServers,
  serversMenu,
  useServerSessionStates,
} from '../connections/commands';
import { editGroup, editProfile } from '../connections/editors';
import { SESSION_DOT, SESSION_TEXT } from '../connections/status';
import { plural } from '../metrics/format';
import { importSshConfig } from '../home/hosts';
import { startServerDrag } from '../sidebar/dnd';
import { Inspector } from './Inspector';
import {
  filterServers,
  formatWhen,
  hostPort,
  scopeTitle,
  serversCount,
  serversIn,
  sortedByName,
} from './scope';

const profileId = (p: SshProfile) => p.id;
const BY_NAME = { column: 'name', direction: 'asc' } as const;

function serverColumns(
  groups: readonly ConnectionGroup[],
  states: Record<string, SessionState>,
): DataTableColumn<SshProfile>[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  return [
    {
      id: 'name',
      header: 'Имя',
      width: 180,
      minWidth: 90,
      grow: true,
      sortValue: (p) => p.name,
      cellTitle: (p) => (states[p.id] ? `${p.name} — ${SESSION_TEXT[states[p.id]!]}` : p.name),
      cell: (p) => {
        const state = states[p.id];
        return (
          <span className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden
              className={cn('size-2 shrink-0 rounded-full', state ? SESSION_DOT[state] : '')}
            />
            <span className="truncate font-medium">{p.name}</span>
            {p.favorite && (
              <Star
                size={12}
                className="shrink-0 fill-warning text-warning"
                aria-label="в избранном"
              />
            )}
          </span>
        );
      },
    },
    {
      id: 'host',
      header: 'Хост',
      width: 190,
      selectable: true,
      // Monospace only for the address; one text size across the row.
      className: 'font-mono',
      sortValue: hostPort,
      cellTitle: hostPort,
      cell: hostPort,
    },
    {
      id: 'user',
      header: 'Пользователь',
      width: 120,
      sortValue: (p) => p.username,
      cellTitle: (p) => p.username,
      cell: (p) => p.username,
    },
    {
      id: 'group',
      header: 'Группа',
      width: 140,
      // No group: «—», last in either direction (null sorts last).
      sortValue: (p) => (p.groupId ? (byId.get(p.groupId)?.name ?? null) : null),
      cell: (p) => {
        const g = p.groupId ? byId.get(p.groupId) : undefined;
        if (!g) return <span className="text-muted-foreground">—</span>;
        return (
          <span className="flex min-w-0 items-center gap-2">
            <GroupIcon icon={g.icon} color={g.color} size={16} />
            <span className="truncate">{g.name}</span>
          </span>
        );
      },
    },
    {
      id: 'last',
      header: 'Последнее подключение',
      width: 170,
      descFirst: true,
      className: 'text-muted-foreground tabular-nums',
      // Never connected: last in either direction.
      sortValue: (p) => p.lastConnectedAt ?? null,
      cell: (p) => formatWhen(p.lastConnectedAt),
    },
  ];
}

/**
 * The servers: all of them, the favourites or one group (picked in the
 * sidebar) as a table — Enter or a double click connects the selected ones,
 * Delete removes them, the context menu has the rest — and, on the right, the
 * inspector with the focused server's properties.
 */
export function ServersView() {
  const { profiles, loaded } = useProfiles();
  const groups = useGroups((s) => s.groups);
  const scope = useUi((s) => s.serversScope);
  const selection = useUi((s) => s.serverSelection);
  const focused = useUi((s) => s.focusedServer);
  const inspector = useUi((s) => s.inspector);
  const states = useServerSessionStates();
  const [filter, setFilter] = useState('');
  const [importing, setImporting] = useState(false);
  useBindings();

  // The group shown was deleted: back to all servers.
  const missingGroup = scope.type === 'group' && !groups.some((g) => g.id === scope.id);
  useEffect(() => {
    if (missingGroup && useGroups.getState().loaded) useUi.setState({ serversScope: ALL_SERVERS });
  }, [missingGroup]);

  // By name first: the table's sort is stable, so equal values (one group,
  // never connected) keep this order whatever column is sorted.
  const inScope = useMemo(() => sortedByName(serversIn(profiles, scope)), [profiles, scope]);
  const rows = useMemo(() => filterServers(inScope, filter, groups), [inScope, filter, groups]);
  const columns = useMemo(() => serverColumns(groups, states), [groups, states]);
  const title = scopeTitle(scope, groups);
  const groupId = scope.type === 'group' ? scope.id : null;
  const selectedRows = (ids: readonly string[]) => profiles.filter((p) => ids.includes(p.id));
  const inspectorChord = chordLabel('toggleInspector');

  const spaceMenu = (): CtxItem[] => [
    { label: 'Добавить сервер…', action: () => editProfile('new', groupId) },
    { label: 'Новая группа…', action: () => editGroup('new') },
  ];

  return (
    <>
      <PageHeader
        title={title}
        subtitle={
          loaded
            ? filter.trim() && rows.length !== inScope.length
              ? `${rows.length} из ${inScope.length} ${plural(inScope.length, 'сервера', 'серверов', 'серверов')}`
              : serversCount(inScope.length)
            : undefined
        }
        actions={
          <>
            {profiles.length > 0 && (
              <div className="relative w-56">
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-y-0 left-0 grid aspect-square place-items-center text-muted-foreground"
                >
                  <Search className="size-4" />
                </span>
                <Input
                  type="search"
                  size="md"
                  aria-label="Фильтр таблицы серверов"
                  placeholder="Имя, адрес, пользователь"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && filter) {
                      e.stopPropagation();
                      setFilter('');
                    }
                  }}
                  className="rounded-md pl-(--h-md)"
                />
              </div>
            )}
            <Button
              variant="primary"
              icon={<Plus size={16} />}
              onClick={() => editProfile('new', groupId)}
            >
              Сервер
            </Button>
            <IconButton
              size="md"
              label={inspector ? 'Скрыть инспектор' : 'Показать инспектор'}
              title={`${inspector ? 'Скрыть инспектор' : 'Показать инспектор'}${inspectorChord ? ` (${inspectorChord})` : ''}`}
              aria-pressed={inspector}
              icon={<PanelRight size={16} />}
              onClick={() => useUi.getState().toggleInspector()}
            />
          </>
        }
      />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col p-4">
          {!loaded ? (
            <ListSkeleton />
          ) : profiles.length === 0 ? (
            <EmptyState
              icon={<Server size={24} />}
              title="Серверов пока нет"
              description="Добавьте первый SSH-сервер: адрес, пользователя и способ входа. При первом подключении Jafari Terminal покажет отпечаток ключа сервера для проверки."
              action={
                // The same two ways in as on the Домой page.
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    variant="primary"
                    icon={<Plus size={16} />}
                    onClick={() => editProfile('new', groupId)}
                  >
                    Добавить сервер
                  </Button>
                  <Button
                    icon={<FileInput size={16} />}
                    busy={importing}
                    onClick={async () => {
                      setImporting(true);
                      await importSshConfig();
                      setImporting(false);
                    }}
                  >
                    Импорт из ~/.ssh/config
                  </Button>
                </div>
              }
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg bg-card ring-1 ring-border">
              <DataTable
                label={title}
                tableId="servers"
                rows={rows}
                columns={columns}
                getRowId={profileId}
                defaultSort={BY_NAME}
                selected={selection}
                focused={focused}
                onSelectionChange={(ids, focus) => useUi.getState().selectServers(ids, focus)}
                typeahead={(p) => p.name}
                onActivate={(picked) => {
                  void (async () => {
                    for (const p of picked) await connectServer(p.id);
                  })();
                }}
                onDelete={(picked) => void removeServers(picked)}
                contextMenu={(picked) => (picked.length ? serversMenu(picked) : spaceMenu())}
                rowProps={() => ({
                  draggable: true,
                  // The press already selected the row: drag the selection.
                  onDragStart: (e) =>
                    startServerDrag(e.dataTransfer, useUi.getState().serverSelection),
                })}
                empty={
                  <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                    {inScope.length > 0
                      ? `Нет серверов по запросу «${filter.trim()}».`
                      : scope.type === 'favorites'
                        ? 'В избранном пусто: отметьте сервер звёздочкой (контекстное меню → «В избранное»).'
                        : 'В этой группе нет серверов. Перетащите сюда сервер в боковой панели или добавьте новый.'}
                  </p>
                }
              />
            </div>
          )}
        </div>
        {inspector && <Inspector selected={selectedRows(selection)} focused={focused} />}
      </div>
    </>
  );
}
