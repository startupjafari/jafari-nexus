import { Clock, Download, HardDrive, type LucideIcon } from 'lucide-react';
import type { SshProfile } from '@jafari-terminal/shared-types';

import { contextMenuHandlers } from '../../app/contextMenu';
import { cn } from '../../shared/lib/utils';
import { Card } from '../../shared/ui/card';
import { connectServer, serverMenu } from '../connections/commands';
import { TONE_CLASS } from '../metrics/chips';
import { ago } from '../metrics/format';
import { useMetrics } from '../metrics/store';
import { hostAlerts, type AlertKind } from './hosts';

const KIND_ICON: Record<AlertKind, LucideIcon> = {
  disk: HardDrive,
  updates: Download,
  uptime: Clock,
};

/**
 * «Требуют внимания»: one row per finding, a click opens the server's SSH,
 * the context menu is the server's. Every row says how old its data is
 * (Домой shows last known values). The columns are fractions of the same
 * width, so they line up from row to row.
 */
export function Attention({ servers, now }: { servers: SshProfile[]; now: number }) {
  const known = useMetrics((s) => s.byProfile);
  const alerts = hostAlerts(servers, known);
  const anyData = servers.some((p) => known[p.id]);

  return (
    <section aria-labelledby="home-attention" className="col-span-12 flex flex-col gap-2">
      <div className="flex min-h-(--h-md) items-center gap-2">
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
        <Card className="px-4 text-muted-foreground">
          {anyData ? 'Всё в порядке' : 'Данные о серверах появятся после подключения к ним'}
        </Card>
      ) : (
        // Rows 4 px inside the 8 px card: their radius is 4 px.
        <Card className="gap-0 p-1">
          <ul className="flex flex-col">
            {alerts.map((a) => {
              const Icon = KIND_ICON[a.kind];
              const age = ago(a.at, now);
              return (
                <li key={`${a.profile.id}:${a.kind}`}>
                  <button
                    type="button"
                    title={`${a.reason}: ${a.value} · данные ${age} · подключиться по SSH`}
                    onClick={() => void connectServer(a.profile.id)}
                    {...contextMenuHandlers(() => serverMenu(a.profile))}
                    className="grid h-(--h-md) w-full grid-cols-[auto_minmax(0,2fr)_minmax(0,3fr)_minmax(0,3fr)_minmax(0,2fr)] items-center gap-3 rounded-sm px-3 text-left text-sm transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Icon
                      size={16}
                      aria-hidden
                      className={a.severity === 'crit' ? TONE_CLASS.crit : TONE_CLASS.warn}
                    />
                    <span className="truncate font-medium">{a.profile.name}</span>
                    <span className="truncate text-muted-foreground">{a.reason}</span>
                    <span
                      className={cn(
                        'truncate text-right tabular-nums',
                        a.severity === 'crit' && TONE_CLASS.crit,
                      )}
                    >
                      {a.value}
                    </span>
                    <span className="truncate text-right text-xs text-muted-foreground tabular-nums">
                      {age}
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
