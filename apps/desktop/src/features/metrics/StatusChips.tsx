import { useEffect, useRef, useState, type RefObject } from 'react';

import { useContextMenu, type CtxItem } from '../../app/contextMenu';
import { useStatusBar } from '../../layouts/statusBarStore';
import { cn } from '../../shared/lib/utils';
import { Popover, PopoverContent, PopoverTrigger } from '../../shared/ui/popover';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../../shared/ui/tooltip';
import {
  CHIP_IDS,
  CHIP_NAMES,
  chipView,
  fitChips,
  PINNED_CHIPS,
  TONE_CLASS,
  type ChipId,
  type ChipView,
} from './chips';
import { ago, isStale } from './format';
import { MetricPanel } from './MetricPopover';
import { Sparkline, SPARK_SLOTS } from './Sparkline';
import { latest, useMetrics } from './store';
import { useNow } from './summary';
import './metrics.css';

/** One chip's box; the measuring copies use it too, so widths match. */
const CHIP_BOX =
  'inline-flex h-(--h-xs) shrink-0 items-center gap-1 rounded-sm px-2 whitespace-nowrap tabular-nums';

/** Whatever shrinks inside a side zone (a long `user@host`): marked with `data-truncate`. */
function naturalWidth(el: HTMLElement | null): number {
  if (!el) return 0;
  let w = el.scrollWidth;
  el.querySelectorAll<HTMLElement>('[data-truncate]').forEach((t) => {
    w += t.scrollWidth - t.clientWidth;
  });
  return w;
}

/**
 * Room for the chips with the centre kept in the middle of the bar: the
 * three-zone grid gives both sides the same width, so the wider side's
 * content decides (`1fr auto 1fr`).
 */
function centreRoom(bar: HTMLElement, left: HTMLElement | null, right: HTMLElement | null): number {
  const cs = getComputedStyle(bar);
  const inner =
    bar.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  const gap = parseFloat(cs.columnGap) || 0;
  return inner - 2 * gap - 2 * Math.max(naturalWidth(left), naturalWidth(right));
}

/**
 * The centre of the status bar for a connected SSH session (task §7): CPU
 * with its sparkline, RAM, Disk, Load 1m, Net ↓↑, Uptime — the ones the user
 * keeps on (right click: the list). Hover — exact numbers; click — the last
 * 15 minutes and the busiest processes above the bar. When the bar is too
 * narrow, chips go from the right; CPU and RAM always stay.
 *
 * Fitting: every enabled chip is also rendered into an invisible row, so each
 * width is known even for the hidden ones; a ResizeObserver on the bar, its
 * side zones and that row re-fits on the next frame (no layout read/write in
 * one pass, no observer loop).
 */
export function StatusChips({
  sessionId,
  bar,
  left,
  right,
}: {
  sessionId: string;
  /** The status bar and the content of its side zones. */
  bar: RefObject<HTMLElement | null>;
  left: RefObject<HTMLElement | null>;
  right: RefObject<HTMLElement | null>;
}) {
  const enabled = useStatusBar((s) => s.chips);
  const m = useMetrics((s) => s.bySession[sessionId]);
  const sample = m?.failed ? null : latest(m);
  const now = useNow();
  // The probe stopped answering (a hung channel): the last numbers stay, dimmed, with their age.
  const stale = sample !== null && isStale(sample.at, now);
  const views = enabled.map((id) => {
    const v = chipView(id, sample, m?.info ?? null, m?.raw?.disk?.mount);
    return stale ? { ...v, tip: `${v.tip} · данные ${ago(sample.at, now)}` } : v;
  });
  const spark = (m?.samples ?? []).slice(-SPARK_SLOTS).map((s) => s.cpu);

  const measure = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(CHIP_IDS.length);
  const [open, setOpen] = useState<ChipId | null>(null);

  useEffect(() => {
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const row = measure.current;
        if (!bar.current || !row || bar.current.clientWidth === 0) return;
        const room = centreRoom(bar.current, left.current, right.current);
        const widths = Array.from(row.children, (c) => (c as HTMLElement).offsetWidth);
        const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
        setCount((prev) => fitChips(widths, gap, room, prev));
      });
    };
    fit();
    // No ResizeObserver (jsdom in tests): every chip stays.
    if (typeof ResizeObserver === 'undefined') return () => cancelAnimationFrame(frame);
    const observer = new ResizeObserver(fit);
    const watched = [
      bar.current,
      left.current,
      right.current,
      measure.current,
      // A shrinking `user@host` keeps its zone's box: watch the label itself.
      ...(left.current?.querySelectorAll('[data-truncate]') ?? []),
    ];
    for (const el of watched) if (el) observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [bar, left, right]);

  const shown = views.slice(0, Math.max(count, PINNED_CHIPS.size));
  // A chip pushed out by a narrower window takes its popover with it.
  const openId = open && shown.some((v) => v.id === open) ? open : null;

  const menu = useContextMenu((): CtxItem[] => {
    const on = useStatusBar.getState().chips;
    return CHIP_IDS.map((id) => ({
      label: CHIP_NAMES[id],
      checked: on.includes(id),
      // CPU and RAM are the bar's minimum: shown checked, not switchable.
      enabled: !PINNED_CHIPS.has(id),
      action: () => useStatusBar.getState().toggleChip(id),
    }));
  });

  return (
    <TooltipProvider delayDuration={300}>
      <div
        role="group"
        aria-label={
          stale ? `Показатели сервера, данные ${ago(sample.at, now)}` : 'Показатели сервера'
        }
        data-stale={stale || undefined}
        className={cn('relative flex items-center gap-1', stale && 'opacity-60')}
        {...menu}
      >
        {shown.map((v) => (
          <Chip
            key={v.id}
            view={v}
            sessionId={sessionId}
            spark={v.id === 'cpu' ? spark : null}
            open={openId === v.id}
            onOpenChange={(o) => setOpen(o ? v.id : null)}
          />
        ))}
        <div
          aria-hidden
          className="pointer-events-none invisible absolute top-0 left-0 h-0 w-0 overflow-hidden"
        >
          <div ref={measure} className="flex w-max items-center gap-1">
            {views.map((v) => (
              <span key={v.id} className={CHIP_BOX}>
                <ChipBody view={v} spark={v.id === 'cpu' ? spark : null} />
              </span>
            ))}
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}

function ChipBody({ view, spark }: { view: ChipView; spark: (number | null)[] | null }) {
  return (
    <>
      {view.label && <span className="text-muted-foreground">{view.label}</span>}
      <span className={cn('font-medium', TONE_CLASS[view.tone])}>{view.value}</span>
      {spark && <Sparkline values={spark} className={TONE_CLASS[view.tone]} />}
    </>
  );
}

function Chip({
  view,
  sessionId,
  spark,
  open,
  onOpenChange,
}: {
  view: ChipView;
  sessionId: string;
  spark: (number | null)[] | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // The tooltip steps aside while the chip's own panel is open above it.
  const [tip, setTip] = useState(false);
  const crit = view.tone === 'crit';
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip open={tip && !open} onOpenChange={setTip}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`${CHIP_NAMES[view.id]}: ${view.tip}`}
              data-level={view.tone}
              className={cn(
                'metric-chip transition-colors',
                CHIP_BOX,
                crit ? 'bg-destructive/10 hover:bg-destructive/20' : 'hover:bg-muted',
                open && !crit && 'bg-muted',
              )}
            >
              <ChipBody view={view} spark={spark} />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" className="tabular-nums">
          {view.tip}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={4}
        aria-label={`${CHIP_NAMES[view.id]}: подробности`}
        className="w-100 p-3"
      >
        <MetricPanel id={view.id} sessionId={sessionId} />
      </PopoverContent>
    </Popover>
  );
}
