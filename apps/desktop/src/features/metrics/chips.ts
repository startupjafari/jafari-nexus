/**
 * The status bar's KPI chips (ADR-0020, task §7): which there are, what each
 * shows, says on hover and draws when opened, and how many fit. Pure — the
 * components are StatusChips / MetricPopover, the visible set is kept by
 * `layouts/statusBarStore.ts`.
 */
import {
  bytes,
  DASH,
  duration,
  level,
  load,
  loadPct,
  LONG_UPTIME_SECS,
  pct,
  rate,
  type Level,
} from './format';
import type { HostInfo, Sample } from './parse';

export type ChipId = 'cpu' | 'ram' | 'disk' | 'load' | 'net' | 'uptime';

/** Display order; when room runs out they go from the end. */
export const CHIP_IDS: readonly ChipId[] = ['cpu', 'ram', 'disk', 'load', 'net', 'uptime'];

/** Always shown: cannot be turned off and are never hidden for lack of room. */
export const PINNED_CHIPS: ReadonlySet<ChipId> = new Set<ChipId>(['cpu', 'ram']);

/** Names in the chip menu, the popover title and for screen readers. */
export const CHIP_NAMES: Record<ChipId, string> = {
  cpu: 'CPU',
  ram: 'RAM',
  disk: 'Диск /',
  load: 'Load 1m',
  net: 'Сеть ↓↑',
  uptime: 'Uptime',
};

/**
 * The visible set from stored JSON (or anything else): known ids in display
 * order, the pinned ones always in. Null when `value` is not a list.
 */
export function normalizeChips(value: unknown): ChipId[] | null {
  if (!Array.isArray(value)) return null;
  const set = new Set<unknown>(value);
  return CHIP_IDS.filter((id) => PINNED_CHIPS.has(id) || set.has(id));
}

/** Extra room a hidden chip needs to come back: no flicker at the boundary. */
export const FIT_SLACK = 8;

/**
 * How many chips, from the start of `widths`, fit into `room` px with `gap`
 * between them. Never fewer than `min` (the pinned ones); a chip beyond `prev`
 * (hidden now) needs `slack` px more to be shown again.
 */
export function fitChips(
  widths: readonly number[],
  gap: number,
  room: number,
  prev: number,
  min = PINNED_CHIPS.size,
  slack = FIT_SLACK,
): number {
  let count = Math.min(min, widths.length);
  let used = widths.slice(0, count).reduce((a, b) => a + b, 0) + gap * Math.max(0, count - 1);
  for (let k = count; k < widths.length; k += 1) {
    const next = used + gap + widths[k]!;
    if (next + (k + 1 > prev ? slack : 0) > room) break;
    used = next;
    count = k + 1;
  }
  return count;
}

/** How a chip's value is coloured: a threshold level, or a plain known value. */
export type Tone = Level | 'plain';

/**
 * Status colours that read in both themes: the light theme's success/warning
 * are too dark on the dark sidebar, there the brighter chart steps of the same
 * hues take over. `none` (no data) stays muted.
 */
export const TONE_CLASS: Record<Tone, string> = {
  ok: 'text-success dark:text-chart-3',
  warn: 'text-warning dark:text-chart-4',
  crit: 'text-destructive',
  plain: 'text-foreground',
  none: 'text-muted-foreground',
};

export interface ChipView {
  id: ChipId;
  /** Short name before the value; null — the value speaks for itself (network arrows). */
  label: string | null;
  value: string;
  tone: Tone;
  /** The exact numbers (tooltip). */
  tip: string;
}

const NBSP = '\u00a0';

/** What chip `id` shows for sample `s` (null: no data — every number «—»). */
export function chipView(
  id: ChipId,
  s: Sample | null,
  info: HostInfo | null,
  mount = '/',
): ChipView {
  switch (id) {
    case 'cpu':
      return {
        id,
        label: 'CPU',
        value: pct(s?.cpu),
        tone: level(s?.cpu),
        tip: s?.cpu != null ? `${s.cpu.toFixed(1)}${NBSP}%` : DASH,
      };
    case 'ram':
      return {
        id,
        label: 'RAM',
        value: pct(s?.mem),
        tone: level(s?.mem),
        tip:
          s?.mem != null && s.memUsed !== null && s.memTotal !== null
            ? `${bytes(s.memUsed)} из ${bytes(s.memTotal)} (${Math.round(s.mem)}${NBSP}%)`
            : DASH,
      };
    case 'disk':
      return {
        id,
        label: 'Disk',
        value: pct(s?.disk),
        tone: level(s?.disk),
        tip:
          s?.disk != null && s.diskUsed !== null && s.diskSize !== null
            ? `${bytes(s.diskUsed)} из ${bytes(s.diskSize)} на ${mount}`
            : DASH,
      };
    case 'load': {
      const cpus = info?.cpus ?? null;
      const l1 = s?.load1 ?? null;
      return {
        id,
        label: 'Load',
        value: load(l1),
        tone: level(loadPct(l1, cpus)),
        tip:
          l1 === null
            ? DASH
            : `${load(l1)} / ${load(s?.load5)} / ${load(s?.load15)}${cpus ? ` · ${cpus} CPU` : ''}`,
      };
    }
    case 'net': {
      const known = s?.rx != null || s?.tx != null;
      return {
        id,
        label: null,
        value: `↓${NBSP}${rate(s?.rx)} ↑${NBSP}${rate(s?.tx)}`,
        tone: known ? 'plain' : 'none',
        tip: known ? `↓ ${rate(s?.rx)} · ↑ ${rate(s?.tx)}` : DASH,
      };
    }
    case 'uptime': {
      const up = s?.uptime ?? null;
      const long = up !== null && up > LONG_UPTIME_SECS;
      return {
        id,
        label: 'Uptime',
        value: duration(up),
        // The Домой page lists such hosts under «Требуют внимания».
        tone: up === null ? 'none' : long ? 'warn' : 'plain',
        tip: up === null ? DASH : long ? `${duration(up)} — давно без перезагрузки` : duration(up),
      };
    }
  }
}

/** One line of a chart: values in time order, null — a gap. */
export interface Series {
  label: string;
  values: (number | null)[];
  /** Colour (text-* class; the mark draws in currentColor). */
  cls: string;
  dashed?: boolean;
}

export interface ChartSpec {
  series: Series[];
  /** Top of the value axis (the bottom is 0). */
  max: number;
  /** Where the levels change (70 % / 90 %), drawn as faint dashed lines. */
  thresholds: number[];
  fmt: (n: number | null) => string;
}

const finite = (xs: (number | null)[]) =>
  xs.filter((x): x is number => x !== null && Number.isFinite(x));

/** One series per metric (two for the network); null for uptime — a line that only climbs. */
export function chartSpec(id: ChipId, samples: Sample[], info: HostInfo | null): ChartSpec | null {
  const one = (values: (number | null)[]): Series[] => [
    { label: CHIP_NAMES[id], values, cls: 'text-chart-1' },
  ];
  switch (id) {
    case 'cpu':
      return { series: one(samples.map((s) => s.cpu)), max: 100, thresholds: [70, 90], fmt: pct };
    case 'ram':
      return { series: one(samples.map((s) => s.mem)), max: 100, thresholds: [70, 90], fmt: pct };
    case 'disk':
      return { series: one(samples.map((s) => s.disk)), max: 100, thresholds: [70, 90], fmt: pct };
    case 'load': {
      // Judged against the CPU count, as the chip's colour: 1.0 per CPU is 100 %.
      const cpus = Math.max(1, info?.cpus ?? 1);
      const values = samples.map((s) => s.load1);
      return {
        series: one(values),
        max: Math.max(cpus, ...finite(values)),
        thresholds: [0.7 * cpus, 0.9 * cpus],
        fmt: load,
      };
    }
    case 'net': {
      const rx = samples.map((s) => s.rx);
      const tx = samples.map((s) => s.tx);
      return {
        series: [
          { label: '↓ приём', values: rx, cls: 'text-chart-1' },
          { label: '↑ отдача', values: tx, cls: 'text-muted-foreground', dashed: true },
        ],
        // A floor keeps an idle link from drawing noise across the whole height.
        max: Math.max(1024, ...finite(rx), ...finite(tx)),
        thresholds: [],
        fmt: rate,
      };
    }
    case 'uptime':
      return null;
  }
}

/** Min, max and the newest known value of a series. */
export function seriesStats(values: (number | null)[]): {
  min: number | null;
  max: number | null;
  now: number | null;
} {
  const xs = finite(values);
  if (xs.length === 0) return { min: null, max: null, now: null };
  return { min: Math.min(...xs), max: Math.max(...xs), now: xs[xs.length - 1]! };
}

/** The unbroken runs of `points` (null — a gap); a lone point between gaps is dropped. */
export function splitRuns(points: ([number, number] | null)[]): [number, number][][] {
  const out: [number, number][][] = [];
  let run: [number, number][] = [];
  for (const p of [...points, null]) {
    if (p) {
      run.push(p);
      continue;
    }
    if (run.length >= 2) out.push(run);
    run = [];
  }
  return out;
}

/** SVG `points` text of a run. */
export function svgPoints(run: [number, number][]): string {
  return run.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
}

/** SVG `points` strings for the unbroken runs of `points`: a line needs two. */
export function runs(points: ([number, number] | null)[]): string[] {
  return splitRuns(points).map(svgPoints);
}
