import { useCallback, useEffect, useMemo, useState } from 'react';
import { History, RotateCw, Trash2 } from 'lucide-react';
import type { HistoryEntry } from '@jafari-nexus/shared-types';

import { confirmDestructive } from '../../app/confirm';
import { Button } from '../../components/Button';
import { DataTable, type DataTableColumn } from '../../components/DataTable';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useProfiles } from '../../stores/profiles';
import { toast } from '../../stores/toasts';
import { connectProfile } from '../palette/CommandPalette';
import { EmptyState } from '../../shared/ui/empty-state';
import { Badge } from '../../shared/ui/badge';
import { ListSkeleton } from '../../components/ListSkeleton';

const fail = (e: unknown) => toast.error(describeError(e));

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин ${s % 60} с`;
  const h = Math.floor(m / 60);
  return `${h} ч ${m % 60} мин`;
}

const STATUS: Record<
  HistoryEntry['status'],
  { label: string; cls: string; badge: 'success' | 'secondary' | 'destructive' }
> = {
  connected: { label: 'подключено', cls: 'text-success', badge: 'success' },
  disconnected: { label: 'завершено', cls: 'text-muted-foreground', badge: 'secondary' },
  failed: { label: 'ошибка', cls: 'text-destructive', badge: 'destructive' },
};

const historyId = (h: HistoryEntry) => h.id;
const BY_START = { column: 'started', direction: 'desc' } as const;
const address = (h: HistoryEntry) => `${h.username}@${h.host}:${h.port}`;
const duration = (h: HistoryEntry, now: number) =>
  h.status === 'failed' ? null : (h.endedAt ?? now) - h.startedAt;

/** Each saved profile among `rows` once (a profile may appear in many entries). */
function connectable(rows: HistoryEntry[], known: ReadonlySet<string>): string[] {
  return [
    ...new Set(rows.flatMap((h) => (h.profileId && known.has(h.profileId) ? [h.profileId] : []))),
  ];
}

function historyColumns(now: number, known: ReadonlySet<string>): DataTableColumn<HistoryEntry>[] {
  return [
    {
      id: 'profile',
      header: 'Профиль',
      width: 150,
      minWidth: 80,
      grow: true,
      className: 'font-medium',
      sortValue: (h) => h.profileName,
      cell: (h) => h.profileName,
    },
    {
      id: 'address',
      header: 'Адрес',
      width: 200,
      selectable: true,
      className: 'font-mono text-xs text-muted-foreground',
      sortValue: address,
      cellTitle: address,
      cell: address,
    },
    {
      id: 'started',
      header: 'Начало',
      width: 150,
      descFirst: true,
      className: 'text-xs text-muted-foreground tabular-nums',
      sortValue: (h) => h.startedAt,
      cell: (h) => new Date(h.startedAt).toLocaleString('ru-RU'),
    },
    {
      id: 'duration',
      header: 'Длительность',
      width: 110,
      align: 'end',
      descFirst: true,
      className: 'text-xs text-muted-foreground tabular-nums',
      sortValue: (h) => duration(h, now),
      cell: (h) => {
        const ms = duration(h, now);
        return ms === null ? '—' : formatDuration(ms);
      },
    },
    {
      id: 'status',
      header: 'Итог',
      width: 240,
      sortValue: (h) => STATUS[h.status].label,
      cellTitle: (h) => h.errorCode ?? undefined,
      cell: (h) => (
        <span className={`flex min-w-0 items-center gap-2 text-xs ${STATUS[h.status].cls}`}>
          <Badge variant={STATUS[h.status].badge} className="py-0 text-[11px]">
            {STATUS[h.status].label}
          </Badge>
          {h.errorCode && (
            <span className="truncate">
              {describeError({ code: h.errorCode, message: h.errorCode })}
            </span>
          )}
        </span>
      ),
    },
    {
      id: 'actions',
      header: '',
      width: 120,
      align: 'end',
      resizable: false,
      cell: (h) => {
        const exists = !!h.profileId && known.has(h.profileId);
        return (
          <Button
            size="sm"
            // Enter and double-click do the same; the grid stays one Tab stop.
            tabIndex={-1}
            className="h-5 rounded-md px-2 text-xs"
            disabled={!exists}
            title={exists ? undefined : 'Профиль удалён'}
            onClick={() => connectProfile(h.profileId!)}
          >
            Подключиться
          </Button>
        );
      },
    },
  ];
}

/** Recent SSH connections (no passwords are ever stored). */
export function HistoryPanel() {
  const [rows, setRows] = useState<HistoryEntry[] | null>(null);
  const profiles = useProfiles((s) => s.profiles);
  // "Now" for rows still connected; refreshed with the list.
  const [now, setNow] = useState(0);
  const refresh = useCallback(
    () =>
      api.historyList(200).then((r) => {
        setNow(Date.now());
        setRows(r);
      }, fail),
    [],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const clearAll = async () => {
    const ok = await confirmDestructive({
      title: 'Очистить историю подключений?',
      message: 'Все записи истории будут удалены.',
      action: 'Очистить',
    }).catch((e: unknown) => {
      fail(e);
      return false;
    });
    if (ok) await api.historyClear().then(refresh, fail);
  };

  const known = useMemo(() => new Set(profiles.map((p) => p.id)), [profiles]);
  const columns = useMemo(() => historyColumns(now, known), [now, known]);
  const connect = (picked: HistoryEntry[]) => connectable(picked, known).forEach(connectProfile);

  if (rows === null) return <ListSkeleton />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-4 flex shrink-0 items-center justify-between">
        <p className="text-xs text-muted-foreground">
          Последние SSH-подключения: когда, куда, сколько длилось и чем закончилось. Пароли не
          хранятся.
        </p>
        <div className="flex gap-2">
          <Button icon={<RotateCw size={13} />} onClick={() => void refresh()}>
            Обновить
          </Button>
          <Button
            icon={<Trash2 size={13} />}
            disabled={rows.length === 0}
            onClick={() => void clearAll()}
          >
            Очистить
          </Button>
        </div>
      </div>
      {rows.length === 0 ? (
        <EmptyState
          icon={<History size={22} />}
          title="История пуста"
          description="Здесь появятся подключения: к чему, когда и чем закончилось."
        />
      ) : (
        <div className="flex min-h-0 max-w-5xl flex-col overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
          <DataTable
            label="История подключений"
            tableId="history"
            rows={rows}
            columns={columns}
            getRowId={historyId}
            defaultSort={BY_START}
            typeahead={(h) => h.profileName}
            onActivate={connect}
            // The core keeps no per-entry delete, so the menu only reconnects.
            contextMenu={(picked) => {
              const ids = connectable(picked, known);
              return [
                ids.length > 0 && {
                  label: ids.length > 1 ? `Подключиться (${ids.length})` : 'Подключиться',
                  action: () => ids.forEach(connectProfile),
                },
              ];
            }}
          />
        </div>
      )}
    </div>
  );
}
