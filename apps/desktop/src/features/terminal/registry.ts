import { Terminal, type ITerminalOptions } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import type { TerminalSettings } from '@jafari-nexus/shared-types';

import { api } from '../../ipc/api';
import { InputQueue } from './input';
import { DEFAULT_FONT_STACK, TERMINAL_THEMES } from './theme';

/**
 * Live xterm.js instances, one per session, kept outside React so a tab can
 * move between panes (Phase 4) or be hidden without losing its screen and
 * scrollback. React components only mount/unmount the host element.
 */
export interface TermHandle {
  readonly sessionId: string;
  readonly term: Terminal;
  readonly host: HTMLDivElement;
  readonly input: InputQueue;
  readonly search: SearchAddon;
  renderer: 'webgl' | 'dom';
  /** Bytes received from the core so far (diagnostics / tests). */
  received: number;
  opened: boolean;
  fit(): { cols: number; rows: number } | null;
  dispose(): void;
}

export interface TermHooks {
  onTitle(title: string): void;
  onInputError(e: unknown): void;
  /** Called for Ctrl+Shift+C/V and other app chords; return true if handled. */
  onAppKey(e: KeyboardEvent): boolean;
  /** Paste interception (multi-line confirmation). Return true to let it through. */
  onPaste(text: string): boolean;
  onSelection(text: string): void;
}

const handles = new Map<string, TermHandle>();

type Router = (sessionId: string, data: string, binary: boolean) => Promise<void>;
/** Input destination; broadcast mode replaces it (set once by the app). */
let router: Router = (id, data, binary) => api.sessionWrite(id, data, binary);
export function setInputRouter(r: Router) {
  router = r;
}

export function getTerm(sessionId: string): TermHandle | undefined {
  return handles.get(sessionId);
}

export function allTerms(): TermHandle[] {
  return [...handles.values()];
}

export function terminalOptions(
  settings: TerminalSettings,
  theme: 'dark' | 'light',
): ITerminalOptions {
  return {
    fontSize: settings.fontSize,
    fontFamily: settings.fontFamily.trim() || DEFAULT_FONT_STACK,
    scrollback: settings.scrollback,
    cursorBlink: settings.cursorBlink,
    theme: TERMINAL_THEMES[theme],
    allowProposedApi: true, // unicode11
    // Links from OSC 8 are not opened in this version (ADR-0008: only via the
    // core, after confirmation — not implemented yet). Never window.open().
    linkHandler: { activate: () => {}, allowNonHttpProtocols: false },
    macOptionIsMeta: true,
    rightClickSelectsWord: false,
  };
}

/** Creates the terminal for a session and wires input, title and keys. */
export function createTerm(
  sessionId: string,
  options: ITerminalOptions,
  hooks: TermHooks,
): TermHandle {
  const existing = handles.get(sessionId);
  if (existing) return existing;

  const term = new Terminal(options);
  const fit = new FitAddon();
  term.loadAddon(fit);
  const unicode = new Unicode11Addon();
  term.loadAddon(unicode);
  term.unicode.activeVersion = '11';
  const search = new SearchAddon({ highlightLimit: 2000 });
  term.loadAddon(search);

  // OSC 52 lets the remote side write the clipboard: off (ADR-0008). xterm
  // ignores it without the clipboard addon; claim it explicitly anyway.
  term.parser.registerOscHandler(52, () => true);

  const host = document.createElement('div');
  host.className = 'nx-term-host';
  host.dataset.session = sessionId;

  const input = new InputQueue(
    (data, binary) => router(sessionId, data, binary),
    hooks.onInputError,
  );
  term.onData((d) => input.push(d));
  term.onBinary((d) => input.push(d, true));
  term.onTitleChange((t) => hooks.onTitle(t));
  term.onSelectionChange(() => {
    const sel = term.getSelection();
    if (sel) hooks.onSelection(sel);
  });
  term.attachCustomKeyEventHandler((e) => {
    // false = xterm ignores it and the event reaches the app shortcuts.
    if (e.type === 'keydown' && hooks.onAppKey(e)) return false;
    return true;
  });
  // Capture phase: decide before xterm's own paste listener runs.
  host.addEventListener(
    'paste',
    (e) => {
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!hooks.onPaste(text)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );

  const handle: TermHandle = {
    sessionId,
    term,
    host,
    input,
    search,
    renderer: 'dom',
    received: 0,
    opened: false,
    fit() {
      if (!handle.opened || !host.isConnected || host.clientWidth === 0) return null;
      const dims = fit.proposeDimensions();
      if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return null;
      const cols = Math.max(2, Math.min(1000, dims.cols));
      const rows = Math.max(1, Math.min(500, dims.rows));
      if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
      return { cols, rows };
    },
    dispose() {
      handles.delete(sessionId);
      term.dispose();
      host.remove();
    },
  };
  handles.set(sessionId, handle);
  return handle;
}

/** Puts the terminal into `container`; opens it on first mount (xterm needs layout). */
export function mountTerm(handle: TermHandle, container: HTMLElement) {
  container.appendChild(handle.host);
  if (!handle.opened) {
    handle.term.open(handle.host);
    handle.opened = true;
    handle.renderer = tryWebgl(handle.term) ? 'webgl' : 'dom';
    return;
  }
  // Re-attached (split, tab switch, moved pane): the renderer keeps showing
  // a blank canvas until the next output unless the screen is redrawn.
  requestAnimationFrame(() => {
    if (handle.host.isConnected) handle.term.refresh(0, handle.term.rows - 1);
  });
}

function tryWebgl(term: Terminal): boolean {
  try {
    const webgl = new WebglAddon();
    // Lost GPU context (driver reset, VM): fall back to the DOM renderer.
    webgl.onContextLoss(() => webgl.dispose());
    term.loadAddon(webgl);
    return true;
  } catch {
    return false;
  }
}

/** Feeds a frame from the core and acknowledges it once xterm has parsed it. */
export function writeFrame(handle: TermHandle, frame: ArrayBuffer, ack: (n: number) => void) {
  const bytes = new Uint8Array(frame);
  handle.received += bytes.byteLength;
  handle.term.write(bytes, () => ack(bytes.byteLength));
}
