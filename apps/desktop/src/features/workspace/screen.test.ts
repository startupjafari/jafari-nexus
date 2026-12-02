import { Terminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';

import { flushed, serializeScreen } from './screen';

async function term(data: string, cols = 20, rows = 5, scrollback = 100): Promise<Terminal> {
  const t = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  t.write(data);
  await flushed(t);
  return t;
}

/** Every line of the active buffer as text (scrollback included). */
function text(t: Terminal): string[] {
  const b = t.buffer.active;
  const out: string[] = [];
  for (let y = 0; y < b.length; y++) out.push(b.getLine(y)!.translateToString(true));
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
}

/** Copies `source` into a fresh terminal the way a moved tab does. */
async function copy(source: Terminal): Promise<Terminal> {
  const snap = serializeScreen(source);
  return term(snap.data, snap.cols, snap.rows);
}

describe('screen copy for a moved tab', () => {
  it('keeps the text, the scrollback and the cursor', async () => {
    const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
    const source = await term(`${lines.join('\r\n')}\r\n$ ls`);
    const target = await copy(source);
    expect(text(target)).toEqual(text(source));
    expect(target.buffer.active.baseY).toBe(source.buffer.active.baseY);
    expect(target.buffer.active.cursorY).toBe(source.buffer.active.cursorY);
    expect(target.buffer.active.cursorX).toBe(source.buffer.active.cursorX);
    // Typing goes on where it was.
    target.write('x');
    await flushed(target);
    expect(text(target).at(-1)).toBe('$ lsx');
  });

  it('puts the cursor back above blank lines it left behind', async () => {
    const source = await term('top\r\n\r\n\r\nbottom\x1b[2;3H');
    const target = await copy(source);
    expect(text(target)).toEqual(['top', '', '', 'bottom']);
    expect([target.buffer.active.cursorY, target.buffer.active.cursorX]).toEqual([1, 2]);
  });

  it('keeps colours and attributes cell by cell', async () => {
    const source = await term(
      '\x1b[1;31mred\x1b[0m \x1b[38;2;10;20;30;48;5;200mrgb\x1b[0m \x1b[4;7mu\x1b[0m plain',
    );
    const target = await copy(source);
    const a = source.buffer.active.getLine(0)!;
    const b = target.buffer.active.getLine(0)!;
    for (let x = 0; x < 16; x++) {
      const ca = a.getCell(x)!;
      const cb = b.getCell(x)!;
      expect(cb.getChars(), `x=${x}`).toBe(ca.getChars());
      expect(cb.isBold(), `bold x=${x}`).toBe(ca.isBold());
      expect(cb.isUnderline(), `underline x=${x}`).toBe(ca.isUnderline());
      expect(cb.isInverse(), `inverse x=${x}`).toBe(ca.isInverse());
      expect(cb.getFgColorMode(), `fg mode x=${x}`).toBe(ca.getFgColorMode());
      expect(cb.getFgColor(), `fg x=${x}`).toBe(ca.getFgColor());
      expect(cb.getBgColorMode(), `bg mode x=${x}`).toBe(ca.getBgColorMode());
      expect(cb.getBgColor(), `bg x=${x}`).toBe(ca.getBgColor());
    }
  });

  it('wraps long lines the same way and keeps wide characters', async () => {
    const source = await term(`${'a'.repeat(25)}\r\n日本語 ok`, 10);
    const target = await copy(source);
    expect(text(target)).toEqual(text(source));
    expect(target.buffer.active.getLine(1)!.isWrapped).toBe(true);
    expect(target.buffer.active.getLine(2)!.isWrapped).toBe(true);
  });

  it('brings back a full-screen program: its screen, the shell under it and its modes', async () => {
    const source = await term(
      '$ htop\r\n\x1b[?1049h\x1b[?1h\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[?25l' +
        '\x1b[H\x1b[7m CPU \x1b[0m\x1b[3;2Hrow three\x1b[5;1H',
    );
    const snap = serializeScreen(source);
    expect(snap.alt).toBe(true);
    const target = await term(snap.data, snap.cols, snap.rows);
    expect(target.buffer.active.type).toBe('alternate');
    expect(target.buffer.active.getLine(0)!.translateToString(true)).toBe(
      source.buffer.alternate.getLine(0)!.translateToString(true),
    );
    expect(target.buffer.active.getLine(0)!.getCell(0)!.isInverse()).toBeTruthy();
    expect(target.buffer.active.getLine(2)!.translateToString(true)).toBe(' row three');
    expect([target.buffer.active.cursorY, target.buffer.active.cursorX]).toEqual([4, 0]);
    expect(target.modes.applicationCursorKeysMode).toBe(true);
    expect(target.modes.bracketedPasteMode).toBe(true);
    expect(target.modes.mouseTrackingMode).toBe('vt200');
    // The program quits: the shell's screen is underneath, cursor and all.
    target.write('\x1b[?1049l');
    await flushed(target);
    expect(target.buffer.active.type).toBe('normal');
    expect(text(target)).toEqual(['$ htop']);
    expect(target.buffer.active.cursorY).toBe(1);
  });

  it('drops the oldest lines when the screen is too long', async () => {
    const lines = Array.from({ length: 50 }, (_, i) => `l${String(i).padStart(2, '0')}`);
    const source = await term(lines.join('\r\n'));
    const snap = serializeScreen(source, 60);
    expect(snap.data.length).toBeLessThan(80);
    const target = await term(snap.data, snap.cols, snap.rows);
    const copied = text(target);
    expect(copied.at(-1)).toBe('l49');
    expect(copied.length).toBeLessThan(lines.length);
  });
});
