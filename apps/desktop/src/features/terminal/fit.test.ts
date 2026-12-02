import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clampGrid,
  measurable,
  PTY_RESIZE_DELAY_MS,
  REFLOW_DELAY_MS,
  REFLOW_IMMEDIATE_LINES,
  TermSizer,
  type Grid,
} from './fit';

function fakeTerm(cols = 100, rows = 30, lines = 30) {
  const t = {
    cols,
    rows,
    lines,
    resizes: [] as string[],
    resize(c: number, r: number) {
      t.cols = c;
      t.rows = r;
      t.resizes.push(`${c}x${r}`);
    },
  };
  return t;
}

function setup(opts: { pty?: Grid | null; lines?: number; fail?: boolean } = {}) {
  const term = fakeTerm(100, 30, opts.lines ?? 30);
  const sent: string[] = [];
  const send = vi.fn((g: Grid) => {
    sent.push(`${g.cols}x${g.rows}`);
    return opts.fail ? Promise.reject(new Error('closing')) : Promise.resolve();
  });
  const sizer = new TermSizer(
    term,
    send,
    opts.pty === undefined ? { cols: 100, rows: 30 } : opts.pty,
  );
  return { term, sent, send, sizer };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('clampGrid', () => {
  it('keeps proposals inside what the PTY accepts', () => {
    expect(clampGrid({ cols: 0, rows: 0 })).toEqual({ cols: 2, rows: 1 });
    expect(clampGrid({ cols: 5000, rows: 900 })).toEqual({ cols: 1000, rows: 500 });
    expect(clampGrid({ cols: 120.9, rows: 40.2 })).toEqual({ cols: 120, rows: 40 });
    expect(clampGrid({ cols: NaN, rows: 3 })).toBeNull();
    expect(clampGrid({ cols: Infinity, rows: 3 })).toBeNull();
    expect(clampGrid(undefined)).toBeNull();
  });
});

describe('measurable', () => {
  it('refuses detached and hidden (0×0) hosts', () => {
    const host = document.createElement('div');
    expect(measurable(host)).toBe(false); // not in the document
    document.body.appendChild(host);
    const size = (w: number, h: number) => {
      Object.defineProperty(host, 'clientWidth', { configurable: true, value: w });
      Object.defineProperty(host, 'clientHeight', { configurable: true, value: h });
    };
    size(0, 0);
    expect(measurable(host)).toBe(false);
    size(800, 0);
    expect(measurable(host)).toBe(false);
    size(800, 600);
    expect(measurable(host)).toBe(true);
    host.remove();
  });
});

describe('TermSizer', () => {
  it('resizes the grid at once and the PTY once the drag settles', async () => {
    const { term, sent, sizer } = setup();
    for (let cols = 101; cols <= 140; cols++) {
      sizer.apply({ cols, rows: 40 });
      await vi.advanceTimersByTimeAsync(16); // one frame per ResizeObserver callback
    }
    expect(term.cols).toBe(140);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(PTY_RESIZE_DELAY_MS);
    expect(sent).toEqual(['140x40']);
    expect(sizer.ptySize).toEqual({ cols: 140, rows: 40 });
  });

  it('sends nothing when the size did not change', async () => {
    const { sent, sizer } = setup();
    sizer.apply({ cols: 100, rows: 30 }); // what the session was opened with
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual([]);
    // There and back within the delay: the PTY never needs to know.
    sizer.apply({ cols: 90, rows: 30 });
    sizer.apply({ cols: 100, rows: 30 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual([]);
  });

  it('sends the first fit when the PTY size is unknown (adopted session)', async () => {
    const { sent, sizer } = setup({ pty: null });
    sizer.apply({ cols: 100, rows: 30 });
    await vi.advanceTimersByTimeAsync(PTY_RESIZE_DELAY_MS);
    expect(sent).toEqual(['100x30']);
  });

  it('defers column changes of a big buffer (reflow) but not row changes', async () => {
    const { term, sent, sizer } = setup({ lines: REFLOW_IMMEDIATE_LINES + 1 });
    sizer.apply({ cols: 90, rows: 25 });
    expect(term.resizes).toEqual(['100x25']); // rows only, no reflow yet
    sizer.apply({ cols: 80, rows: 25 });
    await vi.advanceTimersByTimeAsync(REFLOW_DELAY_MS - 1);
    expect(term.cols).toBe(100);
    await vi.advanceTimersByTimeAsync(1);
    // One reflow for the whole drag, and the PTY told right away.
    expect(term.resizes).toEqual(['100x25', '80x25']);
    expect(sent).toEqual(['80x25']);
  });

  it('tells the PTY only the final size when a small buffer grows big mid-drag', async () => {
    const { term, sent, sizer } = setup();
    sizer.apply({ cols: 110, rows: 30 }); // small buffer: at once, PTY pending
    term.lines = REFLOW_IMMEDIATE_LINES + 1; // output arrives meanwhile
    sizer.apply({ cols: 120, rows: 30 }); // now deferred
    await vi.advanceTimersByTimeAsync(1000);
    expect(term.resizes).toEqual(['110x30', '120x30']);
    expect(sent).toEqual(['120x30']);
  });

  it('cancels a deferred reflow when the columns come back', async () => {
    const { term, sent, sizer } = setup({ lines: 10_000 });
    sizer.apply({ cols: 90, rows: 30 });
    sizer.apply({ cols: 100, rows: 30 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(term.resizes).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('sends again on the next fit when a resize failed', async () => {
    const { sent, sizer } = setup({ fail: true });
    sizer.apply({ cols: 120, rows: 30 });
    await vi.advanceTimersByTimeAsync(PTY_RESIZE_DELAY_MS);
    expect(sent).toEqual(['120x30']);
    expect(sizer.ptySize).toBeNull();
    sizer.apply({ cols: 120, rows: 30 });
    await vi.advanceTimersByTimeAsync(PTY_RESIZE_DELAY_MS);
    expect(sent).toEqual(['120x30', '120x30']);
  });

  it('tells the PTY again after an SSH connect (size changed during the handshake)', async () => {
    const { sent, sizer } = setup({ pty: null });
    sizer.resync(); // not fitted yet: the first fit will send
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual([]);
    sizer.apply({ cols: 140, rows: 40 });
    await vi.advanceTimersByTimeAsync(PTY_RESIZE_DELAY_MS);
    expect(sent).toEqual(['140x40']);
    sizer.resync();
    await vi.advanceTimersByTimeAsync(PTY_RESIZE_DELAY_MS);
    expect(sent).toEqual(['140x40', '140x40']);
  });

  it('drops pending work when disposed', async () => {
    const { term, sent, sizer } = setup({ lines: 10_000 });
    sizer.apply({ cols: 80, rows: 30 });
    sizer.dispose();
    await vi.advanceTimersByTimeAsync(1000);
    sizer.apply({ cols: 70, rows: 20 });
    expect(term.resizes).toEqual([]);
    expect(sent).toEqual([]);
  });
});
