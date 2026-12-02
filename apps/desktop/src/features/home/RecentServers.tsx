import type { SyntheticEvent } from 'react';
import { ArrowRight } from 'lucide-react';
import type { ConnectionGroup, SshProfile } from '@jafari-terminal/shared-types';

import { contextMenuHandlers } from '../../app/contextMenu';
import { GroupIcon } from '../../components/GroupIcon';
import { cn } from '../../shared/lib/utils';
import { Button } from '../../shared/ui/button';
import { Card } from '../../shared/ui/card';
import { useGroups } from '../../stores/groups';
import { ALL_SERVERS, useUi } from '../../stores/ui';
import { connectServer, openServerSftp, serverMenu } from '../connections/commands';
import { ago, DASH, level, pct, type Level } from '../metrics/format';
import { useOnlineProfiles } from '../metrics/summary';
import { useMetrics, type KnownHost } from '../metrics/store';
import { address } from './hosts';

const LEVEL_BG: Record<Level, string> = {
  ok: 'bg-success',
  warn: 'bg-warning',
  crit: 'bg-destructive',
  none: 'bg-transparent',
};

/** «Недавние»: equal cards of the last used servers, double click connects. */
export function RecentServers({ servers, now }: { servers: SshProfile[]; now: number }) {
  const groups = useGroups((s) => s.groups);
  const known = useMetrics((s) => s.byProfile);
  const online = useOnlineProfiles();
  const byId = new Map(groups.map((g) => [g.id, g]));

  return (
    <section aria-labelledby="home-recent" className="col-span-12 flex flex-col gap-2">
      <div className="flex h-8 items-center justify-between gap-2">
        <h2 id="home-recent" className="text-sm font-semibold">
          Недавние
        </h2>
        <Button
          size="md"
          variant="ghost"
          className="gap-2 text-muted-foreground"
          onClick={() => useUi.getState().openServers(ALL_SERVERS)}
        >
          Все серверы
          <ArrowRight size={16} aria-hidden />
        </Button>
      </div>
      {/* Rows of equal height (`auto-rows-fr`): every card is the same size. */}
      <div className="grid auto-rows-fr grid-cols-1 gap-(--gap) @min-[560px]:grid-cols-2 @min-[880px]:grid-cols-3">
        {servers.map((p) => (
          <ServerCard
            key={p.id}
            profile={p}
            group={p.groupId ? (byId.get(p.groupId) ?? null) : null}
            known={known[p.id]}
            online={online.has(p.id)}
            now={now}
          />
        ))}
      </div>
    </section>
  );
}

/**
 * The live session's probe writes the server's last known snapshot as well
 * (`useMetrics.byProfile`, CPU carried over the first probe), so that one
 * snapshot is the newest data either way; `online` says whether it is live.
 */
function ServerCard({
  profile: p,
  group,
  known,
  online,
  now,
}: {
  profile: SshProfile;
  group: ConnectionGroup | null;
  known: KnownHost | undefined;
  online: boolean;
  now: number;
}) {
  const sample = known?.sample ?? null;
  const info = known?.info ?? null;
  const freshness = known ? ago(known.at, now) : null;
  const caption = !freshness
    ? 'Нет данных — подключитесь'
    : online
      ? `Обновлено ${freshness}`
      : `Данные: ${freshness}`;
  const stop = (e: SyntheticEvent) => e.stopPropagation();

  return (
    <Card
      role="group"
      aria-label={p.name}
      className="gap-3 px-4"
      onDoubleClick={() => void connectServer(p.id)}
      {...contextMenuHandlers(() => serverMenu(p))}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex h-6 items-center gap-2">
          <span
            role="img"
            aria-label={online ? 'подключён' : 'не подключён'}
            title={online ? 'Подключён' : 'Не подключён'}
            className={cn(
              'size-2 shrink-0 rounded-full',
              online ? 'bg-success' : 'bg-muted-foreground/50',
            )}
          />
          <span className="min-w-0 flex-1 truncate font-medium" title={p.name}>
            {p.name}
          </span>
        </div>
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span className="flex h-4 min-w-0 items-center gap-2">
            {group ? (
              <GroupIcon icon={group.icon} color={group.color} size={16} />
            ) : (
              <span aria-hidden className="size-4 shrink-0" />
            )}
            <span className="truncate">{group?.name ?? 'Без группы'}</span>
          </span>
          <span className="truncate font-mono" title={`${p.username}@${address(p.host, p.port)}`}>
            {address(p.host, p.port)}
          </span>
          <span className="truncate" title={info?.kernel ?? undefined}>
            {info?.os ?? 'ОС неизвестна'}
          </span>
        </div>
        <div className="flex flex-col gap-1" title={caption}>
          <Meter label="CPU" value={sample?.cpu} />
          <Meter label="RAM" value={sample?.mem} />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{caption}</span>
        <Button
          size="md"
          variant="outline"
          onClick={() => void connectServer(p.id)}
          onDoubleClick={stop}
        >
          SSH
        </Button>
        <Button
          size="md"
          variant="outline"
          onClick={() => void openServerSftp(p.id)}
          onDoubleClick={stop}
        >
          SFTP
        </Button>
      </div>
    </Card>
  );
}

/** A mini bar: label, level-coloured fill, the value right-aligned. */
function Meter({ label, value }: { label: string; value: number | null | undefined }) {
  const known = value !== null && value !== undefined;
  const width = known ? Math.min(100, Math.max(0, value)) : 0;
  return (
    <div className="flex h-4 items-center gap-2 text-xs">
      <span className="w-8 shrink-0 text-muted-foreground">{label}</span>
      <span
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={known ? Math.round(width) : undefined}
        aria-valuetext={known ? pct(value) : 'нет данных'}
        className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
      >
        <span
          className={cn('block h-full rounded-full', LEVEL_BG[level(value)])}
          style={{ width: `${width}%` }}
        />
      </span>
      <span className="w-10 shrink-0 text-right tabular-nums">{known ? pct(value) : DASH}</span>
    </div>
  );
}
