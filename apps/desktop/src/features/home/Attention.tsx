import { Clock, Download, HardDrive, type LucideIcon } from 'lucide-react';
import type { SshProfile } from '@jafari-terminal/shared-types';

import { cn } from '../../shared/lib/utils';
import { Card } from '../../shared/ui/card';
import { connectServer } from '../connections/commands';
import { ago } from '../metrics/format';
import { useMetrics } from '../metrics/store';
import { hostAlerts, type AlertKind } from './hosts';

const KIND_ICON: Record<AlertKind, LucideIcon> = {
  disk: HardDrive,
  updates: Download,
  uptime: Clock,
};

/** «Требуют внимания»: one row per finding, a click opens the server's SSH. */
export function Attention({ servers, now }: { servers: SshProfile[]; now: number }) {
  const known = useMetrics((s) => s.byProfile);
  const alerts = hostAlerts(servers, known);
  const anyData = servers.some((p) => known[p.id]);

  return (
    <section aria-labelledby="home-attention" className="col-span-12 flex flex-col gap-2">
      <div className="flex h-8 items-center gap-2">
        <h2 id="home-attention" className="text-sm font-semibold">
          Требуют внимания
        </h2>
        {alerts.length > 0 && (
          <span className="rounded-sm bg-muted px-1 text-xs text-muted-foreground tabular-nums">
            {alerts.length}
          </span>
        )}
      </div>
      {alerts.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {anyData ? 'Всё в порядке' : 'Данные о серверах появятся после подключения к ним'}
        </p>
      ) : (
        // Rows 4 px inside the 8 px card: their radius is 4 px.
        <Card className="gap-0 p-1">
          <ul className="flex flex-col">
            {alerts.map((a) => {
              const Icon = KIND_ICON[a.kind];
              return (
                <li key={`${a.profile.id}:${a.kind}`}>
                  <button
                    type="button"
                    title={`Данные: ${ago(a.at, now)} · подключиться по SSH`}
                    onClick={() => void connectServer(a.profile.id)}
                    className="grid h-8 w-full grid-cols-[auto_minmax(0,1fr)_minmax(0,2fr)_auto] items-center gap-3 rounded-sm px-3 text-left text-sm transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Icon
                      size={16}
                      aria-hidden
                      className={a.severity === 'crit' ? 'text-destructive' : 'text-warning'}
                    />
                    <span className="truncate font-medium">{a.profile.name}</span>
                    <span className="truncate text-muted-foreground">{a.reason}</span>
                    <span
                      className={cn(
                        'text-right tabular-nums',
                        a.severity === 'crit' && 'text-destructive',
                      )}
                    >
                      {a.value}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </section>
  );
}
