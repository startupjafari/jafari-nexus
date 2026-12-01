import { ArrowDown, ArrowUp, RotateCw, X } from 'lucide-react';
import type { ConflictPolicy } from '@jafari-nexus/shared-types';

import { Button, IconButton } from '../../components/Button';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useFiles } from '../../stores/files';
import { toast } from '../../stores/toasts';
import { formatSize } from './format';
import { Badge } from '../../shared/ui/badge';
import { Choice } from '../../components/Choice';

const STATE_LABEL: Record<string, string> = {
  queued: 'в очереди',
  running: 'передача',
  conflict: 'имя занято',
  done: 'готово',
  skipped: 'пропущено',
  failed: 'ошибка',
  cancelled: 'отменено',
};

const POLICIES: { value: ConflictPolicy; label: string }[] = [
  { value: 'ask', label: 'спрашивать' },
  { value: 'overwrite', label: 'заменять' },
  { value: 'rename', label: 'сохранять обе' },
  { value: 'skip', label: 'пропускать' },
];

export function TransferList() {
  const transfers = Object.values(useFiles((s) => s.transfers));
  const { policy, setPolicy } = useFiles();
  const active = transfers.filter((t) => t.state === 'running' || t.state === 'queued');
  const run = (f: () => Promise<unknown>) => f().catch((e) => toast.error(describeError(e)));

  return (
    <section
      aria-label="Очередь передач"
      className="flex max-h-56 min-h-24 shrink-0 flex-col overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10"
    >
      <header className="flex items-center gap-3 border-b border-border px-4 py-2 text-xs">
        <span className="text-sm font-semibold">Передачи</span>
        <Badge variant={active.length ? 'default' : 'secondary'}>
          {active.length ? `активно ${active.length}` : 'нет активных'}
        </Badge>
        <label className="ml-auto flex items-center gap-2 whitespace-nowrap text-muted-foreground">
          При совпадении имён
          <Choice<ConflictPolicy>
            label="Политика конфликтов"
            size="sm"
            className="h-7 min-w-36 text-xs"
            value={policy}
            onChange={setPolicy}
            options={POLICIES}
          />
        </label>
        <Button
          size="sm"
          onClick={() =>
            run(async () => {
              await api.transfersClear();
              await useFiles.getState().loadTransfers();
            })
          }
        >
          Очистить завершённые
        </Button>
      </header>
      <ul className="min-h-0 flex-1 overflow-auto">
        {transfers.length === 0 && (
          <li className="px-4 py-4 text-center text-xs text-muted-foreground">
            Очередь пуста. Перетащите файлы между панелями или нажмите F5.
          </li>
        )}
        {[...transfers].reverse().map((t) => {
          const name = (t.direction === 'upload' ? t.localPath : t.remotePath).split(/[\\/]/).pop();
          const pct = t.size
            ? Math.min(100, (t.transferred / t.size) * 100)
            : t.state === 'done'
              ? 100
              : 0;
          return (
            <li
              key={t.id}
              className="flex items-center gap-2 border-b border-border/60 px-4 py-1.5 text-xs last:border-b-0"
              aria-label={`${name}: ${STATE_LABEL[t.state]}`}
            >
              {t.direction === 'upload' ? (
                <ArrowUp size={12} className="text-primary" />
              ) : (
                <ArrowDown size={12} className="text-success" />
              )}
              <span className="w-56 truncate" title={`${t.localPath} ⇄ ${t.remotePath}`}>
                {name}
              </span>
              <div
                className="h-1.5 flex-1 overflow-hidden rounded-lg bg-accent"
                role="progressbar"
                aria-valuenow={Math.round(pct)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className={`h-full ${t.state === 'failed' ? 'bg-destructive' : t.state === 'done' ? 'bg-success' : 'bg-primary'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="w-36 text-right text-muted-foreground">
                {formatSize(t.transferred)} / {formatSize(t.size)}
                {t.state === 'running' && t.bytesPerSec > 0 && ` · ${formatSize(t.bytesPerSec)}/с`}
              </span>
              <span
                className={`w-24 ${t.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
                title={t.error ?? undefined}
              >
                {STATE_LABEL[t.state]}
              </span>
              {t.state === 'conflict' && (
                <>
                  <Button
                    size="sm"
                    onClick={() => run(() => api.transferResolve(t.id, 'overwrite'))}
                  >
                    Заменить
                  </Button>
                  <Button size="sm" onClick={() => run(() => api.transferResolve(t.id, 'rename'))}>
                    Обе
                  </Button>
                  <Button size="sm" onClick={() => run(() => api.transferResolve(t.id, 'skip'))}>
                    Пропустить
                  </Button>
                </>
              )}
              {(t.state === 'failed' || t.state === 'cancelled') && (
                <IconButton
                  label={`Повторить ${name}`}
                  icon={<RotateCw size={12} />}
                  onClick={() => run(() => api.transferRetry(t.id))}
                />
              )}
              {!['done', 'skipped', 'failed', 'cancelled'].includes(t.state) && (
                <IconButton
                  label={`Отменить ${name}`}
                  icon={<X size={12} />}
                  onClick={() => run(() => api.transferCancel(t.id))}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
