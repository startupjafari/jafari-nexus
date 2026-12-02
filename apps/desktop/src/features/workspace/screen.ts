/**
 * A terminal's screen as bytes to write into another terminal: what travels
 * with a tab that moves to another window (`app/windows.ts`). The shell keeps
 * running in the core; only what xterm.js shows has to be copied — the
 * scrollback with its colours and attributes, the cursor, a full-screen
 * program's alternate screen and the input modes it set (application cursor
 * keys, bracketed paste, mouse reporting…), so the program goes on working.
 *
 * Written with the public buffer API (`IBufferCell`) — there is no serialize
 * addon in the dependency set. Two states xterm does not expose are read
 * defensively from its internals and skipped if absent: whether the cursor is
 * hidden and the mouse encoding (SGR is assumed when unknown — what current
 * programs ask for).
 */
import type { IBuffer, IBufferCell, IBufferLine, Terminal } from '@xterm/xterm';

/** Longest screen copied (UTF-16 units); older scrollback lines go first. */
export const SCREEN_MAX_CHARS = 4_000_000;

export interface ScreenSnapshot {
  /** Write this into a fresh terminal of `cols`×`rows` to see the same screen. */
  data: string;
  cols: number;
  rows: number;
  /** A full-screen program (alternate screen) runs: it should redraw itself. */
  alt: boolean;
}

const CSI = '\x1b[';
/** xterm's colour mode of a cell set with 30–37/90–97 (vs `38;5;n`). */
const CM_P16 = 0x1000000;

/** SGR parameters of a cell (no leading reset); '' = default. */
function cellSgr(c: IBufferCell): string {
  const p: string[] = [];
  if (c.isBold()) p.push('1');
  if (c.isDim()) p.push('2');
  if (c.isItalic()) p.push('3');
  if (c.isUnderline()) p.push('4');
  if (c.isBlink()) p.push('5');
  if (c.isInverse()) p.push('7');
  if (c.isInvisible()) p.push('8');
  if (c.isStrikethrough()) p.push('9');
  if (c.isOverline()) p.push('53');
  const rgb = (v: number) => `${(v >> 16) & 255};${(v >> 8) & 255};${v & 255}`;
  // The 16 colours as set (30–37/90–97), so the copy is the same cell.
  const p16 = (v: number, base: number, bright: number) => `${v < 8 ? base + v : bright + v - 8}`;
  const fg = c.getFgColor();
  if (c.isFgRGB()) p.push(`38;2;${rgb(fg)}`);
  else if (c.getFgColorMode() === CM_P16) p.push(p16(fg, 30, 90));
  else if (c.isFgPalette()) p.push(`38;5;${fg}`);
  const bg = c.getBgColor();
  if (c.isBgRGB()) p.push(`48;2;${rgb(bg)}`);
  else if (c.getBgColorMode() === CM_P16) p.push(p16(bg, 40, 100));
  else if (c.isBgPalette()) p.push(`48;5;${bg}`);
  return p.join(';');
}

/** Nothing to see: no character, default background, not inverse. */
function blank(c: IBufferCell): boolean {
  const ch = c.getChars();
  return (ch === '' || ch === ' ') && c.isBgDefault() && !c.isInverse();
}

/**
 * One line from column 0, trailing blanks dropped unless the next line
 * continues it (a wrapped line must fill the row to wrap the same way).
 */
function lineData(line: IBufferLine, cols: number, cell: IBufferCell, keepTail: boolean): string {
  let end = Math.min(cols, line.length);
  if (!keepTail) {
    while (end > 0) {
      const c = line.getCell(end - 1, cell);
      if (!c || !blank(c)) break;
      end -= 1;
    }
  }
  let out = '';
  let sgr = '';
  for (let x = 0; x < end; x++) {
    const c = line.getCell(x, cell);
    if (!c) break;
    const width = c.getWidth();
    if (width === 0) continue; // the right half of a wide character
    const next = cellSgr(c);
    if (next !== sgr) {
      out += `${CSI}0${next ? `;${next}` : ''}m`;
      sgr = next;
    }
    out += c.getChars() || ' ';
  }
  return sgr ? `${out}${CSI}0m` : out;
}

/**
 * The normal buffer with its scrollback, as lines joined by CR LF (or by
 * nothing where a line wraps on), then the cursor put back on its row and
 * column. `maxChars` drops the oldest lines first.
 */
function normalData(buffer: IBuffer, cols: number, maxChars: number): string {
  const cell = buffer.getNullCell();
  const cursorLine = buffer.baseY + buffer.cursorY;
  let last = cursorLine;
  for (let y = buffer.length - 1; y > cursorLine; y--) {
    const line = buffer.getLine(y);
    if (line && line.translateToString(true) !== '') {
      last = y;
      break;
    }
  }
  const lines: { text: string; wrapped: boolean }[] = [];
  for (let y = 0; y <= last; y++) {
    const line = buffer.getLine(y);
    if (!line) {
      lines.push({ text: '', wrapped: false });
      continue;
    }
    const next = buffer.getLine(y + 1);
    const continues = y < last && !!next?.isWrapped;
    lines.push({ text: lineData(line, cols, cell, continues), wrapped: line.isWrapped });
  }
  // Keep the newest lines within the limit; never start inside a wrapped run.
  let first = lines.length;
  let size = 0;
  while (first > 0 && size + lines[first - 1]!.text.length + 2 <= maxChars) {
    first -= 1;
    size += lines[first]!.text.length + 2;
  }
  while (first < lines.length && lines[first]!.wrapped) first += 1;
  let out = '';
  for (let i = first; i < lines.length; i++) {
    if (i > first && !lines[i]!.wrapped) out += '\r\n';
    out += lines[i]!.text;
  }
  // Back to the cursor: up from the last line written, then the column.
  const up = last - cursorLine;
  if (up > 0) out += `${CSI}${up}A`;
  out += `${CSI}${Math.min(buffer.cursorX, cols - 1) + 1}G`;
  return out;
}

/** The alternate screen (no scrollback): row by row, then the cursor. */
function altData(buffer: IBuffer, cols: number, rows: number): string {
  const cell = buffer.getNullCell();
  let out = `${CSI}H${CSI}2J`;
  for (let y = 0; y < rows; y++) {
    const line = buffer.getLine(buffer.baseY + y);
    if (!line) continue;
    const text = lineData(line, cols, cell, false);
    if (text) out += `${CSI}${y + 1};1H${text}`;
  }
  return `${out}${CSI}${buffer.cursorY + 1};${Math.min(buffer.cursorX, cols - 1) + 1}H`;
}

const MOUSE_MODES: Record<string, string> = {
  x10: '9',
  vt200: '1000',
  drag: '1002',
  any: '1003',
};

/** What xterm keeps outside its public API, if this version has it. */
function internals(term: Terminal): { cursorHidden?: boolean; mouseEncoding?: string } {
  try {
    const core = (term as unknown as { _core?: Record<string, unknown> })._core;
    const coreService = core?.coreService as { isCursorHidden?: unknown } | undefined;
    const mouse = core?.coreMouseService as { activeEncoding?: unknown } | undefined;
    return {
      cursorHidden:
        typeof coreService?.isCursorHidden === 'boolean' ? coreService.isCursorHidden : undefined,
      mouseEncoding: typeof mouse?.activeEncoding === 'string' ? mouse.activeEncoding : undefined,
    };
  } catch {
    return {};
  }
}

/** The input and output modes a program set, as the sequences that set them. */
function modesData(term: Terminal): string {
  const m = term.modes;
  let out = '';
  if (m.applicationCursorKeysMode) out += `${CSI}?1h`;
  if (m.applicationKeypadMode) out += '\x1b=';
  if (m.bracketedPasteMode) out += `${CSI}?2004h`;
  if (m.insertMode) out += `${CSI}4h`;
  if (m.reverseWraparoundMode) out += `${CSI}?45h`;
  if (m.sendFocusMode) out += `${CSI}?1004h`;
  if (!m.wraparoundMode) out += `${CSI}?7l`;
  const { cursorHidden, mouseEncoding } = internals(term);
  const tracking = MOUSE_MODES[m.mouseTrackingMode];
  if (tracking) {
    out += `${CSI}?${tracking}h`;
    if (mouseEncoding === undefined || mouseEncoding === 'SGR') out += `${CSI}?1006h`;
    else if (mouseEncoding === 'SGR_PIXELS') out += `${CSI}?1016h`;
  }
  if (cursorHidden) out += `${CSI}?25l`;
  return out;
}

/** Copies the terminal's screen (call after its pending writes are parsed). */
export function serializeScreen(term: Terminal, maxChars = SCREEN_MAX_CHARS): ScreenSnapshot {
  const { cols, rows } = term;
  const alt = term.buffer.active.type === 'alternate';
  let data = normalData(term.buffer.normal, cols, maxChars);
  // `?1049h` saves the normal cursor and switches, as the program did.
  if (alt) data += `${CSI}?1049h${altData(term.buffer.alternate, cols, rows)}`;
  data += modesData(term);
  return { data, cols, rows, alt };
}

/** Resolves once everything written to the terminal so far is parsed. */
export function flushed(term: Pick<Terminal, 'write'>): Promise<void> {
  return new Promise((resolve) => term.write('', resolve));
}
