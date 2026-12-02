import { cn } from '../../shared/lib/utils';
import { runs } from './chips';

/** Samples the line spans: about a minute at the 4 s probe. */
export const SPARK_SLOTS = 16;

const W = 32;
const H = 12;

/**
 * The last few percentages as a 32×12 line in the current text colour —
 * where the chip's number is heading. Newest at the right edge; while the
 * history is short the line starts further right. Decorative: the chip's
 * number and tooltip carry the value.
 */
export function Sparkline({
  values,
  className,
}: {
  /** Percent, oldest first; null — a gap. */
  values: readonly (number | null)[];
  className?: string;
}) {
  const last = values.slice(-SPARK_SLOTS);
  const step = W / (SPARK_SLOTS - 1);
  const offset = SPARK_SLOTS - last.length;
  const points = last.map((v, i): [number, number] | null =>
    v === null
      ? null
      : [(offset + i) * step, H - 1 - (Math.min(100, Math.max(0, v)) / 100) * (H - 2)],
  );
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${W} ${H}`}
      className={cn('h-3 w-8 shrink-0 overflow-visible', className)}
    >
      {runs(points).map((p) => (
        <polyline
          key={p}
          points={p}
          fill="none"
          stroke="currentColor"
          strokeWidth={1}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}
