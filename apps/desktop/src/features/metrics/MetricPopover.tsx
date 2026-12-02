import { useEffect, useState, type PointerEvent as ReactPointerEvent } from 'react';

import { cn } from '../../shared/lib/utils';
import {
  CHIP_NAMES,
  chartSpec,
  chipView,
  seriesStats,
  TONE_CLASS,
  splitRuns,
  svgPoints,
  type ChartSpec,
  type ChipId,
} from './chips';
import { ago, DASH, duration, freshness, type Freshness } from './format';
import type { HostInfo, Sample } from './parse';
import { HISTORY_MS, latest, useMetrics, type HostMetrics } from './store';
import { useNow } from './summary';

/** What the process table is: the reference command it mirrors. */
export const TOP_COMMAND = 'ps aux --sort=-%cpu | head -6';

/**
 * What opens above a chip on click: the metric over the last 15 minutes and
 * the five busiest processes (loaded once per opening). Lives inside the
 * chip's PopoverContent, so it mounts when the popover opens.
 */
export function MetricPanel({ id, sessionId }: { id: ChipId; sessionId: string }) {
  const m = useMetrics((s) => s.bySession[sessionId]) as HostMetrics | undefined;
  const samples = m?.samples ?? [];
  const info = m?.info ?? null;
  const now = m?.failed ? null : latest(m);
  const view = chipView(id, now, info, m?.raw?.disk?.mount);
  const spec = chartSpec(id, samples, info);
  // How old the newest numbers are: the right end of the chart is that sample.
  const clock = useNow();
  const fresh = freshness(now?.at, clock);
  // The sample under the pointer, by time: indices shift as old samples drop off.
  const [hoverAt, setHoverAt] = useState<number | null>(null);
  const hover = hoverAt === null ? -1 : samples.findIndex((s) => s.at === hoverAt);
  const hovered = hover >= 0 ? samples[hover] : undefined;

  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="flex h-(--h-xs) items-center justify-between gap-2">
        <span className="font-medium text-foreground">{CHIP_NAMES[id]}</span>
        <span className="truncate text-right text-muted-foreground tabular-nums">
          {hovered && spec ? readout(spec, hover, hovered.at) : view.tip}
        </span>
      </div>
      {spec ? (
        <Chart
          spec={spec}
          samples={samples}
          fresh={fresh}
          hover={hover >= 0 ? hover : null}
          onHover={(i) => setHoverAt(i === null ? null : (samples[i]?.at ?? null))}
        />
      ) : (
        <HostFacts sample={now} info={info} age={now ? ago(now.at, clock) : DASH} />
      )}
      <div role="separator" className="h-px shrink-0 bg-border" />
      <TopProcesses sessionId={sessionId} metrics={m} />
    </div>
  );
}

/** «14:03:12 · 23%», «14:03:12 · ↓ приём 1.2 МБ/с · ↑ отдача 80 КБ/с». */
function readout(spec: ChartSpec, i: number, at: number): string {
  const one = spec.series.length === 1;
  const values = spec.series.map((s) => {
    const v = spec.fmt(s.values[i] ?? null);
    return one ? v : `${s.label} ${v}`;
  });
  return [new Date(at).toLocaleTimeString('ru-RU'), ...values].join(' · ');
}

/** Chart box, in SVG units = CSS px (the popover is 400 px wide with 12 px padding). */
const CW = 376;
const CH = 96;

function Chart({
  spec,
  samples,
  fresh,
  hover,
  onHover,
}: {
  spec: ChartSpec;
  samples: Sample[];
  fresh: Freshness | null;
  hover: number | null;
  onHover: (i: number | null) => void;
}) {
  const end = samples[samples.length - 1]?.at ?? 0;
  const start = end - HISTORY_MS;
  const x = (at: number) => ((at - start) / HISTORY_MS) * CW;
  const y = (v: number) => CH - 1 - (Math.min(v, spec.max) / spec.max) * (CH - 2);
  const enough = samples.length >= 2;
  const single = spec.series.length === 1;

  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!enough) return;
    const r = e.currentTarget.getBoundingClientRect();
    const at = start + ((e.clientX - r.left) / Math.max(1, r.width)) * HISTORY_MS;
    let best = 0;
    for (let i = 1; i < samples.length; i += 1) {
      if (Math.abs(samples[i]!.at - at) < Math.abs(samples[best]!.at - at)) best = i;
    }
    onHover(best);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <svg
          role="img"
          aria-label={`${spec.series.map((s) => s.label).join(', ')} за 15 минут`}
          viewBox={`0 0 ${CW} ${CH}`}
          preserveAspectRatio="none"
          className="block h-24 w-full overflow-visible"
          onPointerMove={onMove}
          onPointerLeave={() => onHover(null)}
        >
          <line
            x1={0}
            x2={CW}
            y1={CH - 0.5}
            y2={CH - 0.5}
            className="stroke-border"
            vectorEffect="non-scaling-stroke"
          />
          {spec.thresholds
            .filter((t) => t < spec.max)
            .map((t) => (
              <line
                key={t}
                x1={0}
                x2={CW}
                y1={y(t)}
                y2={y(t)}
                className="stroke-muted-foreground/40"
                strokeDasharray="2 4"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          {enough &&
            spec.series.map((s) => {
              const parts = splitRuns(
                s.values.map((v, i) => (v === null ? null : [x(samples[i]!.at), y(v)])),
              );
              return (
                <g key={s.label} className={s.cls}>
                  {single &&
                    parts.map((run) => (
                      <polygon
                        key={`a${run[0]![0]}`}
                        points={`${svgPoints(run)} ${run[run.length - 1]![0].toFixed(1)},${CH} ${run[0]![0].toFixed(1)},${CH}`}
                        fill="currentColor"
                        fillOpacity={0.12}
                      />
                    ))}
                  {parts.map((run) => (
                    <polyline
                      key={`l${run[0]![0]}`}
                      points={svgPoints(run)}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeDasharray={s.dashed ? '4 4' : undefined}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                </g>
              );
            })}
          {hover !== null && samples[hover] && (
            <g>
              <line
                x1={x(samples[hover]!.at)}
                x2={x(samples[hover]!.at)}
                y1={0}
                y2={CH}
                className="stroke-muted-foreground/60"
                vectorEffect="non-scaling-stroke"
              />
              {spec.series.map((s) => {
                const v = s.values[hover];
                return v === null || v === undefined ? null : (
                  <circle
                    key={s.label}
                    cx={x(samples[hover]!.at)}
                    cy={y(v)}
                    r={4}
                    className={cn(s.cls, 'stroke-popover')}
                    fill="currentColor"
                    strokeWidth={2}
                  />
                );
              })}
            </g>
          )}
        </svg>
        {!enough && (
          <div className="absolute inset-0 grid place-items-center text-muted-foreground">
            Собираем данные…
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 text-muted-foreground">
        <span>−15 мин</span>
        <span className={cn('truncate', fresh?.stale && TONE_CLASS.warn)}>
          {fresh ? fresh.text : 'сейчас'}
        </span>
      </div>
      <div className="flex flex-col gap-1">
        {spec.series.map((s) => {
          const st = seriesStats(s.values);
          return (
            <div key={s.label} className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
                {!single && (
                  <svg aria-hidden viewBox="0 0 16 8" className={cn('h-2 w-4 shrink-0', s.cls)}>
                    <line
                      x1={0}
                      x2={16}
                      y1={4}
                      y2={4}
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeDasharray={s.dashed ? '4 4' : undefined}
                    />
                  </svg>
                )}
                {single ? 'за 15 мин' : s.label}
              </span>
              <span className="text-right text-foreground tabular-nums">
                <span className="text-muted-foreground">мин</span> {spec.fmt(st.min)}
                {' · '}
                <span className="text-muted-foreground">макс</span> {spec.fmt(st.max)}
                {' · '}
                <span className="text-muted-foreground">сейчас</span> {spec.fmt(st.now)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Uptime has no chart worth drawing (it only climbs): when the host booted and what it is. */
function HostFacts({
  sample,
  info,
  age,
}: {
  sample: Sample | null;
  info: HostInfo | null;
  /** «12 с назад»: when these numbers were measured. */
  age: string;
}) {
  const up = sample?.uptime ?? null;
  const booted =
    sample && up !== null
      ? new Date(sample.at - up * 1000).toLocaleString('ru-RU', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : DASH;
  const rows: [string, string][] = [
    ['Аптайм', duration(up)],
    ['Загружен', booted],
    ['Хост', info?.hostname ?? DASH],
    ['ОС', info?.os ?? DASH],
    ['Ядро', info?.kernel ?? DASH],
    ['CPU', info?.cpus ? String(info.cpus) : DASH],
    ['Замер', age],
  ];
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="truncate text-foreground" title={v}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function TopProcesses({
  sessionId,
  metrics,
}: {
  sessionId: string;
  metrics: HostMetrics | undefined;
}) {
  const [pending, setPending] = useState(true);
  useEffect(() => {
    let alive = true;
    void useMetrics
      .getState()
      .loadTop(sessionId)
      .finally(() => {
        if (alive) setPending(false);
      });
    return () => {
      alive = false;
    };
  }, [sessionId]);
  const rows = metrics?.top?.rows ?? null;
  const cell = 'h-(--h-xs) px-1';

  return (
    <section aria-label="Топ-5 процессов" className="flex flex-col gap-1">
      <div className="flex h-(--h-xs) items-center justify-between gap-2">
        <span className="font-medium text-foreground">Топ-5 процессов</span>
        <code className="truncate font-mono text-muted-foreground" title={TOP_COMMAND}>
          {TOP_COMMAND}
        </code>
      </div>
      <table className="w-full table-fixed tabular-nums">
        <colgroup>
          <col className="w-14" />
          <col className="w-20" />
          <col className="w-12" />
          <col className="w-12" />
          <col />
        </colgroup>
        <thead className="text-muted-foreground">
          <tr>
            <th scope="col" className={cn(cell, 'text-right font-normal')}>
              PID
            </th>
            <th scope="col" className={cn(cell, 'text-left font-normal')}>
              USER
            </th>
            <th scope="col" className={cn(cell, 'text-right font-normal')}>
              %CPU
            </th>
            <th scope="col" className={cn(cell, 'text-right font-normal')}>
              %MEM
            </th>
            <th scope="col" className={cn(cell, 'text-left font-normal')}>
              COMMAND
            </th>
          </tr>
        </thead>
        <tbody className="text-foreground">
          {rows && rows.length > 0 ? (
            rows.map((p) => (
              <tr key={p.pid}>
                <td className={cn(cell, 'text-right')}>{p.pid}</td>
                <td className={cn(cell, 'truncate text-left')} title={p.user}>
                  {p.user}
                </td>
                <td className={cn(cell, 'text-right')}>{p.cpu.toFixed(1)}</td>
                <td className={cn(cell, 'text-right')}>{p.mem.toFixed(1)}</td>
                <td className={cn(cell, 'truncate text-left font-mono')} title={p.command}>
                  {p.command}
                </td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={5} className={cn(cell, 'text-center text-muted-foreground')}>
                {pending && !rows ? 'Загрузка…' : DASH}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
