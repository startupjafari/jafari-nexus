import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../ipc/api', () => ({
  api: {
    sessionWrite: vi.fn(() => Promise.resolve()),
    sessionResize: vi.fn(() => Promise.resolve()),
  },
}));
vi.mock('../../boot', () => ({ reportToCore: vi.fn() }));

import { api } from '../../ipc/api';
import {
  allTerms,
  createTerm,
  getTerm,
  mountTerm,
  pasteText,
  terminalOptions,
  unmountTerm,
  type TermHooks,
} from './registry';

const settings = {
  fontSize: 13,
  fontFamily: '',
  scrollback: 1000,
  cursorBlink: false,
  copyOnSelect: false,
  confirmMultilinePaste: true,
  defaultShell: '',
  renderer: 'dom' as const,
};

function hooks(over: Partial<TermHooks> = {}): TermHooks {
  return {
    onTitle: () => {},
    onInputError: () => {},
    onAppKey: () => false,
    onPaste: () => true,
    onSelection: () => {},
    ...over,
  };
}

const write = (h: ReturnType<typeof createTerm>, s: string) =>
  new Promise<void>((r) => h.term.write(s, r));

function pasteEvent(text: string) {
  const e = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'clipboardData', { value: { getData: () => text } });
  return e;
}

afterEach(() => {
  for (const h of allTerms()) h.dispose();
  vi.mocked(api.sessionResize).mockClear();
});

describe('terminal registry', () => {
  it('keeps near-invisible colours readable (white on light, black on dark)', () => {
    for (const theme of ['light', 'dark'] as const)
      expect(terminalOptions(settings, theme).minimumContrastRatio).toBeGreaterThan(1);
  });

  it('starts the grid at the size the PTY was opened with', () => {
    const h = createTerm('s1', terminalOptions(settings, 'dark'), hooks(), { cols: 100, rows: 30 });
    expect([h.term.cols, h.term.rows]).toEqual([100, 30]);
    expect(h.sizer.ptySize).toEqual({ cols: 100, rows: 30 });
  });

  it('lays out wide characters with Unicode 11 (emoji, CJK) and keeps combining marks in one cell', async () => {
    const h = createTerm('s1', terminalOptions(settings, 'dark'), hooks(), { cols: 20, rows: 5 });
    expect(h.term.unicode.activeVersion).toBe('11');
    await write(h, '😀中éx');
    const line = h.term.buffer.active.getLine(0)!;
    const cell = (i: number) => line.getCell(i)!;
    expect([cell(0).getChars(), cell(0).getWidth()]).toEqual(['😀', 2]);
    expect(cell(1).getWidth()).toBe(0);
    expect([cell(2).getChars(), cell(2).getWidth()]).toEqual(['中', 2]);
    expect([cell(4).getChars(), cell(4).getWidth()]).toEqual(['é', 1]);
    expect(cell(5).getChars()).toBe('x');
    expect(h.term.buffer.active.cursorX).toBe(6);
  });

  it('wraps a long line at the grid width and reflows it on resize', async () => {
    const h = createTerm('s1', terminalOptions(settings, 'dark'), hooks(), { cols: 10, rows: 5 });
    await write(h, 'abcdefghijklmnopqrstuvwxy\r\n$ ');
    const row = (i: number) => h.term.buffer.active.getLine(i)!.translateToString(true);
    expect([row(0), row(1), row(2)]).toEqual(['abcdefghij', 'klmnopqrst', 'uvwxy']);
    expect(h.term.buffer.active.getLine(1)!.isWrapped).toBe(true);
    h.term.resize(20, 5);
    expect([row(0), row(1)]).toEqual(['abcdefghijklmnopqrst', 'uvwxy']);
  });

  it('sends every native paste through the guard, sanitised', () => {
    const onPaste = vi.fn(() => true);
    const h = createTerm('s1', terminalOptions(settings, 'dark'), hooks({ onPaste }));
    const paste = vi.spyOn(h.term, 'paste').mockImplementation(() => {});
    const e = pasteEvent('ls\x1b[201~\x0f');
    h.host.dispatchEvent(e);
    expect(onPaste).toHaveBeenCalledWith('ls\x1b[201~\x0f');
    expect(paste).toHaveBeenCalledWith('ls');
    // xterm's own listener never sees it (it would paste the raw text).
    expect(e.defaultPrevented).toBe(true);
  });

  it('holds a paste the guard keeps for confirmation', () => {
    const h = createTerm('s1', terminalOptions(settings, 'dark'), hooks({ onPaste: () => false }));
    const paste = vi.spyOn(h.term, 'paste').mockImplementation(() => {});
    h.host.dispatchEvent(pasteEvent('rm -rf x\n'));
    expect(paste).not.toHaveBeenCalled();
  });

  it('pastes nothing when nothing is left after sanitising', () => {
    const term = { paste: vi.fn() };
    pasteText(term, '\x1b\x03');
    expect(term.paste).not.toHaveBeenCalled();
    pasteText(term, 'echo ok');
    expect(term.paste).toHaveBeenCalledWith('echo ok');
  });

  it('never fits a terminal that is not on screen', async () => {
    const h = createTerm('s1', terminalOptions(settings, 'dark'), hooks(), null);
    expect(h.fit()).toBeNull(); // never opened
    await new Promise((r) => setTimeout(r, 100));
    expect(api.sessionResize).not.toHaveBeenCalled();
    expect([h.term.cols, h.term.rows]).toEqual([80, 24]);
  });

  it('does not fit or resize the PTY while its pane is hidden (0×0)', async () => {
    const h = createTerm('s1', terminalOptions(settings, 'dark'), hooks(), { cols: 100, rows: 30 });
    // xterm watches the pixel ratio with the legacy MediaQueryList API.
    const matchMedia = window.matchMedia;
    vi.spyOn(window, 'matchMedia').mockImplementation((q) => ({
      ...matchMedia(q),
      addListener: () => {},
      removeListener: () => {},
    }));
    const container = document.createElement('div');
    document.body.appendChild(container); // jsdom: no layout, 0×0 like `display: none`
    mountTerm(h, container);
    expect(h.opened).toBe(true);
    expect(h.host.parentElement).toBe(container);
    expect(h.fit()).toBeNull();
    await new Promise((r) => setTimeout(r, 100));
    expect(api.sessionResize).not.toHaveBeenCalled();
    expect([h.term.cols, h.term.rows]).toEqual([100, 30]);
    unmountTerm(h);
    expect(h.host.isConnected).toBe(false);
    container.remove();
    vi.mocked(window.matchMedia).mockRestore();
  });

  it('forgets a disposed terminal', () => {
    const h = createTerm('s1', terminalOptions(settings, 'dark'), hooks());
    h.dispose();
    expect(getTerm('s1')).toBeUndefined();
    expect(allTerms()).toEqual([]);
  });
});
