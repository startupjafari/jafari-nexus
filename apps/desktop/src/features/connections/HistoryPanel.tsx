import { useCallback, useEffect, useState } from 'react';
import { History, RotateCw, Trash2 } from 'lucide-react';
import type { HistoryEntry } from '@jafari-nexus/shared-types';

import { confirmDestructive } from '../../app/confirm';
import { contextMenuHandlers } from '../../app/contextMenu';
import { Button } from '../../components/Button';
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

  if (rows === null) return <ListSkeleton />;
  return (
    <>
      <div className="mb-4 flex items-center justify-between">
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
        <div className="max-w-5xl overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
          <table className="w-full text-[13px]" aria-label="История подключений">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Сервер</th>
                <th className="px-4 py-2.5 font-medium">Начало</th>
                <th className="px-4 py-2.5 font-medium">Длительность</th>
                <th className="px-4 py-2.5 font-medium">Итог</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {rows.map((h) => {
                const exists = !!h.profileId && profiles.some((p) => p.id === h.profileId);
                return (
                  <tr
                    key={h.id}
                    className="border-t border-border transition-colors hover:bg-muted/50"
                    // The core keeps no per-entry delete, so the menu only reconnects.
                    {...contextMenuHandlers(() => [
                      exists && {
                        label: 'Подключиться',
                        action: () => connectProfile(h.profileId!),
                      },
                    ])}
                  >
                    <td className="px-4 py-2.5">
                      <p className="font-medium">{h.profileName}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {h.username}@{h.host}:{h.port}
                      </p>
                    </td>
                    <td className="px-4 text-xs text-muted-foreground">
                      {new Date(h.startedAt).toLocaleString('ru-RU')}
                    </td>
                    <td className="px-4 text-xs text-muted-foreground tabular-nums">
                      {h.status === 'failed'
                        ? '—'
                        : formatDuration((h.endedAt ?? now) - h.startedAt)}
                    </td>
                    <td className={`px-4 py-2.5 text-xs ${STATUS[h.status].cls}`}>
                      <Badge variant={STATUS[h.status].badge}>{STATUS[h.status].label}</Badge>
                      {h.errorCode && (
                        <span className="mt-1 block text-[11px]" title={h.errorCode}>
                          {describeError({ code: h.errorCode, message: h.errorCode })}
                        </span>
                      )}
                    </td>
                    <td className="px-3 text-right">
                      <Button
                        size="sm"
                        disabled={!exists}
                        title={exists ? undefined : 'Профиль удалён'}
                        onClick={() => connectProfile(h.profileId!)}
                      >
                        Подключиться
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
