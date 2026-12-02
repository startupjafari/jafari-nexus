import { useRef, type KeyboardEvent, type PointerEvent } from 'react';

import { cn } from '../../shared/lib/utils';

const STEP = 16;

/** Pane widths snap to the 4 px grid (ADR-0020), then stay within [min, max]. */
export function clampWidth(v: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, Math.round(v / 4) * 4)));
}

/**
 * The edge between a pane and the content (WAI-ARIA window splitter): drag
 * it, or focus it and press ←/→ (Home/End: narrowest/widest); a double click
 * puts the default width back. `grow` is the direction that widens the pane:
 * 1 for a pane on the left (sidebar), −1 for one on the right (inspector).
 * `onChange` follows the pointer; `onCommit` gets the width to remember.
 */
export function Splitter({
  label,
  value,
  min,
  max,
  fallback,
  grow,
  onChange,
  onCommit,
  className,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  /** The default width (double click). */
  fallback: number;
  grow: 1 | -1;
  onChange: (width: number) => void;
  onCommit: (width: number) => void;
  className?: string;
}) {
  const drag = useRef<{ x: number; from: number; last: number } | null>(null);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, from: value, last: value };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    d.last = clampWidth(d.from + grow * (e.clientX - d.x), min, max);
    onChange(d.last);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    onCommit(d.last);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    if (e.key === 'ArrowLeft') next = value - grow * STEP;
    else if (e.key === 'ArrowRight') next = value + grow * STEP;
    else if (e.key === 'Home') next = min;
    else if (e.key === 'End') next = max;
    if (next === null) return;
    e.preventDefault();
    const w = clampWidth(next, min, max);
    onChange(w);
    onCommit(w);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title="Потяните, чтобы изменить ширину; двойной щелчок — по умолчанию"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => {
        onChange(fallback);
        onCommit(fallback);
      }}
      onKeyDown={onKeyDown}
      className={cn(
        // An 8 px grip centred on the pane's edge (`-right-1` / `-left-1`), drawn as 1 px.
        'absolute inset-y-0 z-20 w-2 cursor-col-resize outline-none',
        'before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2',
        'hover:before:bg-primary/60 focus-visible:before:w-0.5 focus-visible:before:bg-primary',
        className,
      )}
    />
  );
}

/** A remembered pane width (try/catch: storage may be unavailable). */
export function readWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = Number(localStorage.getItem(key));
    return v > 0 ? clampWidth(v, min, max) : fallback;
  } catch {
    return fallback;
  }
}

export function writeWidth(key: string, width: number) {
  try {
    localStorage.setItem(key, String(width));
  } catch {
    // Storage unavailable: the width lasts for this run only.
  }
}
