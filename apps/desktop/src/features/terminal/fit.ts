/**
 * Keeping a terminal's grid and its PTY the same size.
 *
 * - The grid follows the pane at once, except column changes of a big buffer:
 *   those reflow every line of the scrollback (hundreds of ms at 50 000 lines),
 *   so during a splitter or window drag they wait until it settles (as VS Code).
 * - The PTY hears the size only once it settles (one SIGWINCH / SSH
 *   window-change per drag, not dozens), and only when it really changed.
 * - Sizes are clamped to what the core accepts (`jafari_pty::validate_size`):
 *   a grid the PTY rejects would leave the two out of step.
 */

export interface Grid {
  cols: number;
  rows: number;
}

/** `jafari_pty::validate_size`. */
export const MIN_COLS = 2;
export const MAX_COLS = 1000;
export const MIN_ROWS = 1;
export const MAX_ROWS = 500;

/** Size a session is opened with, and its grid before the pane is laid out. */
export const INITIAL_GRID: Readonly<Grid> = { cols: 100, rows: 30 };

/** Quiet time before the PTY is told the new size. */
export const PTY_RESIZE_DELAY_MS = 60;
/** Quiet time before a big buffer is reflowed to new columns. */
export const REFLOW_DELAY_MS = 100;
/** Up to this many lines a column change reflows at once. */
export const REFLOW_IMMEDIATE_LINES = 200;

/** A proposed grid (fit addon) as a valid PTY size; null if it cannot be one. */
export function clampGrid(dims: { cols: number; rows: number } | undefined | null): Grid | null {
  if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return null;
  return {
    cols: Math.max(MIN_COLS, Math.min(MAX_COLS, Math.floor(dims.cols))),
    rows: Math.max(MIN_ROWS, Math.min(MAX_ROWS, Math.floor(dims.rows))),
  };
}

/**
 * The host can be measured: in the document and laid out with a real size. A
 * hidden tab or view (`display: none`) is 0×0 — fitting it would shrink the
 * grid to the minimum and send that to the PTY.
 */
export function measurable(host: HTMLElement): boolean {
  return host.isConnected && host.clientWidth > 0 && host.clientHeight > 0;
}

const same = (a: Grid | null, b: Grid | null) =>
  !!a && !!b && a.cols === b.cols && a.rows === b.rows;

/** The parts of an xterm `Terminal` the sizer uses. */
export interface SizerTerm {
  readonly cols: number;
  readonly rows: number;
  /** Lines in the normal buffer: what a column change has to reflow. */
  readonly lines: number;
  resize(cols: number, rows: number): void;
}

export class TermSizer {
  private target: Grid | null = null;
  private reflowTimer: ReturnType<typeof setTimeout> | undefined;
  private ptyTimer: ReturnType<typeof setTimeout> | undefined;
  private ptyWant: Grid | null = null;
  private disposed = false;

  /**
   * `pty`: the size the PTY has now (it was opened with), or null when unknown
   * (a session adopted from another window) — then the first fit is sent.
   */
  constructor(
    private readonly term: SizerTerm,
    private readonly sendPty: (grid: Grid) => Promise<unknown>,
    private pty: Grid | null,
  ) {}

  /** The size the PTY was last told (tests, diagnostics). */
  get ptySize(): Grid | null {
    return this.pty;
  }

  /** The pane now fits `next`. */
  apply(next: Grid) {
    if (this.disposed) return;
    this.target = next;
    const { term } = this;
    if (next.cols !== term.cols && term.lines > REFLOW_IMMEDIATE_LINES) {
      // Rows now (cheap, no reflow); columns once the drag settles.
      if (next.rows !== term.rows) term.resize(term.cols, next.rows);
      // The PTY hears the final size from `settle`, not an intermediate one.
      clearTimeout(this.ptyTimer);
      this.ptyTimer = undefined;
      clearTimeout(this.reflowTimer);
      this.reflowTimer = setTimeout(() => this.settle(), REFLOW_DELAY_MS);
      return;
    }
    clearTimeout(this.reflowTimer);
    this.reflowTimer = undefined;
    if (next.cols !== term.cols || next.rows !== term.rows) term.resize(next.cols, next.rows);
    this.requestPty(next, false);
  }

  /**
   * The PTY may not have the size it was told: an SSH session opens its
   * remote PTY with the size it had when connecting started, so a resize
   * during the handshake does not reach it. Tells it again (once fitted;
   * otherwise the first fit will).
   */
  resync() {
    if (this.disposed) return;
    this.pty = null;
    // A reflow still pending sends the size when it settles.
    if (this.target && this.reflowTimer === undefined) this.requestPty(this.target, false);
  }

  private settle() {
    this.reflowTimer = undefined;
    const t = this.target;
    if (this.disposed || !t) return;
    if (t.cols !== this.term.cols || t.rows !== this.term.rows) this.term.resize(t.cols, t.rows);
    // The layout has been quiet for REFLOW_DELAY_MS already.
    this.requestPty(t, true);
  }

  private requestPty(grid: Grid, now: boolean) {
    this.ptyWant = grid;
    clearTimeout(this.ptyTimer);
    this.ptyTimer = undefined;
    // Back to the size the PTY has (A → B → A within the delay): nothing to send.
    if (same(grid, this.pty)) return;
    if (now) this.flushPty();
    else this.ptyTimer = setTimeout(() => this.flushPty(), PTY_RESIZE_DELAY_MS);
  }

  private flushPty() {
    this.ptyTimer = undefined;
    const grid = this.ptyWant;
    if (this.disposed || !grid || same(grid, this.pty)) return;
    this.pty = grid;
    this.sendPty(grid).catch(() => {
      // Not applied (session busy or closing): send again on the next fit.
      if (this.pty === grid) this.pty = null;
    });
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.reflowTimer);
    clearTimeout(this.ptyTimer);
    this.reflowTimer = undefined;
    this.ptyTimer = undefined;
  }
}
