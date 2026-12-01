import { useCallback, useEffect, useState } from 'react';
import { RotateCw, Trash2 } from 'lucide-react';
import type { HistoryEntry } from '@jafari-nexus/shared-types';

import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useProfiles } from '../../stores/profiles';
import { toast } from '../../stores/toasts';
import { connectProfile } from '../palette/CommandPalette';

const fail = (e: unknown) => toast.error(describeError(e));

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин ${s % 60} с`;
  const h = Math.floor(m / 60);
  return `${h} ч ${m % 60} мин`;
}

const STATUS: Record<HistoryEntry['status'], { label: string; cls: string }> = {
  connected: { label: 'подключено', cls: 'text-success' },
  disconnected: { label: 'завершено', cls: 'text-muted' },
  failed: { label: 'ошибка', cls: 'text-danger' },
};

/** Recent SSH connections (no passwords are ever stored). */
export function HistoryPanel() {
  const [rows, setRows] = useState<HistoryEntry[] | null>(null);
  const [clearing, setClearing] = useState(false);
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

  if (rows === null) return <p className="text-muted">Загрузка…</p>;
  return (
    <>
      <div className="mb-4 flex items-center justify-between">
        <p className="text-xs text-muted">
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
            onClick={() => setClearing(true)}
          >
            Очистить
          </Button>
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted">
          История пуста.
        </div>
      ) : (
        <table className="w-full max-w-5xl text-[13px]" aria-label="История подключений">
          <thead className="text-left text-xs text-muted">
            <tr>
              <th className="py-1 font-medium">Сервер</th>
              <th className="font-medium">Начало</th>
              <th className="font-medium">Длительность</th>
              <th className="font-medium">Итог</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((h) => {
              const exists = !!h.profileId && profiles.some((p) => p.id === h.profileId);
              return (
                <tr key={h.id} className="border-t border-border">
                  <td className="py-1.5">
                    <p>{h.profileName}</p>
                    <p className="font-mono text-xs text-muted">
                      {h.username}@{h.host}:{h.port}
                    </p>
                  </td>
                  <td className="text-xs text-muted">
                    {new Date(h.startedAt).toLocaleString('ru-RU')}
                  </td>
                  <td className="text-xs text-muted tabular-nums">
                    {h.status === 'failed' ? '—' : formatDuration((h.endedAt ?? now) - h.startedAt)}
                  </td>
                  <td className={`text-xs ${STATUS[h.status].cls}`}>
                    {STATUS[h.status].label}
                    {h.errorCode && (
                      <span className="block text-[11px]" title={h.errorCode}>
                        {describeError({ code: h.errorCode, message: h.errorCode })}
                      </span>
                    )}
                  </td>
                  <td className="text-right">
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
      )}
      <Dialog
        open={clearing}
        title="Очистить историю?"
        onClose={() => setClearing(false)}
        footer={
          <>
            <Button onClick={() => setClearing(false)}>Отмена</Button>
            <Button
              variant="danger"
              onClick={async () => {
                await api.historyClear().then(refresh, fail);
                setClearing(false);
              }}
            >
              Очистить
            </Button>
          </>
        }
      >
        <p className="text-[13px]">Все записи истории подключений будут удалены.</p>
      </Dialog>
    </>
  );
}
