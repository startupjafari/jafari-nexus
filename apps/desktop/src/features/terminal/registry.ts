import { Terminal, type ITerminalOptions } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import type { TerminalRenderer, TerminalSettings } from '@jafari-terminal/shared-types';

import { isMac } from '../../app/platform';
import { reportToCore } from '../../boot';
import { api } from '../../ipc/api';
import { clampGrid, measurable, TermSizer, type Grid } from './fit';
import { InputQueue } from './input';
import { sanitizePaste } from './sanitize';
import {
  DEFAULT_FONT_STACK,
  TERMINAL_LINE_HEIGHT,
  TERMINAL_MIN_CONTRAST,
  TERMINAL_THEMES,
} from './theme';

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
  /** Keeps the grid and the PTY the same size (`fit.ts`). */
  readonly sizer: TermSizer;
  renderer: 'webgl' | 'dom';
  /** The WebGL addon while the terminal is on screen with WebGL (Phase 8). */
  webgl: WebglAddon | null;
  /** Canvases the WebGL addon added (their contexts are released explicitly). */
  webglCanvases: HTMLCanvasElement[];
  /** Bytes received from the core so far (diagnostics / tests). */
  received: number;
  opened: boolean;
  /**
   * Fits the grid to the host and tells the PTY once the size settles. Null
   * while the terminal is off screen or hidden (0×0): nothing is resized then.
   */
  fit(): Grid | null;
  dispose(): void;
}

export interface TermHooks {
  onTitle(title: string): void;
  onInputError(e: unknown): void;
  /** Called on keydown; true when it is an app chord (copy/paste, tabs…) the app handles. */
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
    // ADR-0020: 1.3 reads better than xterm's tight 1.0; fit() sizes rows from it.
    lineHeight: TERMINAL_LINE_HEIGHT,
    scrollback: settings.scrollback,
    cursorBlink: settings.cursorBlink,
    theme: TERMINAL_THEMES[theme],
    minimumContrastRatio: TERMINAL_MIN_CONTRAST,
    allowProposedApi: true, // unicode11
    // Links from OSC 8 are not opened in this version (ADR-0008: only via the
    // core, after confirmation — not implemented yet). Never window.open().
    linkHandler: { activate: () => {}, allowNonHttpProtocols: false },
    macOptionIsMeta: true,
    rightClickSelectsWord: false,
  };
}

/**
 * Creates the terminal for a session and wires input, title and keys. `pty`
 * is the size the session was opened with (the grid starts at it, so output
 * that arrives before the pane is laid out wraps where the shell expects);
 * null when unknown (a session adopted from another window).
 */
export function createTerm(
  sessionId: string,
  options: ITerminalOptions,
  hooks: TermHooks,
  pty: Grid | null = null,
): TermHandle {
  const existing = handles.get(sessionId);
  if (existing) return existing;

  const term = new Terminal(pty ? { ...options, cols: pty.cols, rows: pty.rows } : options);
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
  term.attachCustomKeyEventHandler((e) => terminalKeyFilter(e, term, hooks));
  // Capture phase: every native paste (Shift+Insert, middle click, Edit → Paste)
  // goes through the same guard and sanitising as the app's paste chord;
  // xterm's own listener never sees it.
  host.addEventListener(
    'paste',
    (e) => {
      const text = e.clipboardData?.getData('text/plain') ?? '';
      e.preventDefault();
      e.stopImmediatePropagation();
      if (text && hooks.onPaste(text)) pasteText(term, text);
    },
    true,
  );
  const sizer = new TermSizer(
    {
      get cols() {
        return term.cols;
      },
      get rows() {
        return term.rows;
      },
      get lines() {
        return term.buffer.normal.length;
      },
      resize: (cols, rows) => term.resize(cols, rows),
    },
    (grid) => api.sessionResize(sessionId, grid.cols, grid.rows),
    pty,
  );

  const handle: TermHandle = {
    sessionId,
    term,
    host,
    input,
    search,
    sizer,
    renderer: 'dom',
    webgl: null,
    webglCanvases: [],
    received: 0,
    opened: false,
    fit() {
      if (!handle.opened || !measurable(host)) return null;
      // The addon measures the host (the pane's content box) and leaves room
      // for the scrollbar, which xterm 6 draws over the right edge.
      const grid = clampGrid(fit.proposeDimensions());
      if (!grid) return null;
      sizer.apply(grid);
      return grid;
    },
    dispose() {
      handles.delete(sessionId);
      sizer.dispose();
      detachWebgl(handle);
      term.dispose();
      host.remove();
    },
  };
  handles.set(sessionId, handle);
  return handle;
}

/**
 * xterm's key filter; false = xterm ignores the event. App chords then reach
 * the window listener (app shortcuts). On macOS no ⌘ chord ever reaches the
 * shell: xterm would otherwise send ⌘⌫ as DEL and ⌘↩ as CR.
 * Unbound ⌘ chords keep their native meaning (menu items, copy/paste events).
 */
export function terminalKeyFilter(
  e: KeyboardEvent,
  term: Pick<Terminal, 'selectAll'>,
  hooks: Pick<TermHooks, 'onAppKey'>,
): boolean {
  const appChord = e.type === 'keydown' && hooks.onAppKey(e);
  if (isMac && e.metaKey) {
    // ⌘A selects the whole buffer, as in Terminal.app (unless rebound).
    if (
      !appChord &&
      e.type === 'keydown' &&
      e.code === 'KeyA' &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey
    ) {
      term.selectAll();
      e.preventDefault();
    }
    return false;
  }
  return !appChord;
}

/**
 * Pasted text as the terminal receives it: sanitised (`sanitizePaste`), then
 * line ends and bracketed paste mode as xterm does them.
 */
export function pasteText(term: Pick<Terminal, 'paste'>, text: string) {
  const clean = sanitizePaste(text);
  if (clean) term.paste(clean);
}

/** Puts the terminal into `container`; opens it on first mount (xterm needs layout). */
export function mountTerm(handle: TermHandle, container: HTMLElement) {
  watchPixelRatio();
  container.appendChild(handle.host);
  if (!handle.opened) {
    handle.term.open(handle.host);
    handle.opened = true;
    attachRenderer(handle);
    return;
  }
  attachRenderer(handle);
  // Re-attached (split, tab switch, moved pane): the renderer keeps showing
  // a blank canvas until the next output unless the screen is redrawn.
  requestAnimationFrame(() => {
    if (handle.host.isConnected) handle.term.refresh(0, handle.term.rows - 1);
  });
}

/**
 * Takes the terminal off screen. Its WebGL context (GPU/driver memory and a
 * glyph atlas per terminal) is released; the buffer and scrollback stay, and
 * the context is created again when the terminal is shown (Phase 8: memory
 * with many visited tabs).
 */
export function unmountTerm(handle: TermHandle) {
  handle.host.remove();
  detachWebgl(handle);
}

let preference: TerminalRenderer = 'auto';

/** Applies the renderer setting to every terminal on screen. */
export function setRendererPreference(p: TerminalRenderer) {
  if (p === preference) return;
  preference = p;
  reapply();
}

function reapply() {
  for (const h of handles.values()) {
    if (!h.opened || !h.host.isConnected) continue;
    detachWebgl(h);
    attachRenderer(h);
    // WebGL snaps cells to device pixels, the DOM renderer does not: the
    // same pane can hold a different number of columns.
    h.fit();
    h.term.refresh(0, h.term.rows - 1);
  }
}

/** Fits every terminal on screen again (cell size changed without a pane resize). */
export function refitAll() {
  for (const h of handles.values()) h.fit();
}

let pixelRatioWatch: MediaQueryList | null = null;
/**
 * Another monitor or a zoom changes the device pixel ratio and with it the
 * cell size (xterm measures again), but not the pane: no ResizeObserver
 * callback. Without a refit the last columns would be cut off or left empty.
 */
function watchPixelRatio() {
  if (pixelRatioWatch || typeof window.matchMedia !== 'function') return;
  const query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  pixelRatioWatch = query;
  query.addEventListener(
    'change',
    () => {
      pixelRatioWatch = null;
      watchPixelRatio();
      // After xterm's own handler has measured the new cell size.
      requestAnimationFrame(refitAll);
    },
    { once: true },
  );
}

export function wantsWebgl(p: TerminalRenderer, software: boolean): boolean {
  return p === 'webgl' || (p === 'auto' && !software);
}

let softwareHint = false;
/**
 * The core's view of the platform (`AppInfo.softwareGl`): WebKitGTK and
 * WKWebView mask the GPU name, so the WebView alone cannot tell.
 */
export function setSoftwareGlHint(software: boolean) {
  if (software === softwareHint) return;
  softwareHint = software;
  reapply();
}

let softwareGlCache: boolean | null = null;
/** True when WebGL is (or is likely) backed by a software rasteriser. */
export function softwareGl(): boolean {
  if (softwareHint) return true;
  if (softwareGlCache !== null) return softwareGlCache;
  softwareGlCache = false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) {
      softwareGlCache = true; // no WebGL at all: the DOM renderer it is
      return true;
    }
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(
      info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    );
    softwareGlCache = isSoftwareRenderer(name);
    reportToCore('info', `WebGL renderer: ${name.slice(0, 200)} (software: ${softwareGlCache})`);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    softwareGlCache = false;
  }
  return softwareGlCache;
}

export function isSoftwareRenderer(name: string): boolean {
  return /llvmpipe|softpipe|lavapipe|swiftshader|software|microsoft basic render/i.test(name);
}

function attachRenderer(handle: TermHandle) {
  // Probe the GPU only when the choice depends on it.
  const webglWanted = wantsWebgl(preference, preference === 'auto' && softwareGl());
  if (handle.webgl || !webglWanted) {
    handle.renderer = handle.webgl ? 'webgl' : 'dom';
    return;
  }
  try {
    const before = new Set(handle.host.querySelectorAll('canvas'));
    const webgl = new WebglAddon();
    // Lost GPU context (driver reset, VM): fall back to the DOM renderer,
    // whose cells may hold a different number of columns.
    webgl.onContextLoss(() => {
      detachWebgl(handle);
      handle.fit();
    });
    handle.term.loadAddon(webgl);
    handle.webgl = webgl;
    handle.webglCanvases = [...handle.host.querySelectorAll('canvas')].filter(
      (c) => !before.has(c),
    );
    handle.renderer = 'webgl';
  } catch {
    handle.renderer = 'dom';
  }
}

function detachWebgl(handle: TermHandle) {
  const webgl = handle.webgl;
  const canvases = handle.webglCanvases;
  handle.webgl = null;
  handle.webglCanvases = [];
  handle.renderer = 'dom';
  try {
    webgl?.dispose();
  } catch {
    // Already gone with its context.
  }
  // The addon leaves its context to the garbage collector; release it now
  // (memory, and WebViews cap the number of live WebGL contexts).
  for (const c of canvases) {
    const gl = c.getContext('webgl2') ?? c.getContext('webgl');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/** Feeds a frame from the core and acknowledges it once xterm has parsed it. */
export function writeFrame(handle: TermHandle, frame: ArrayBuffer, ack: (n: number) => void) {
  const bytes = new Uint8Array(frame);
  handle.received += bytes.byteLength;
  handle.term.write(bytes, () => ack(bytes.byteLength));
}
