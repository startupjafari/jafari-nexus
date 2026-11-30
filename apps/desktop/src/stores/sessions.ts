import { create } from 'zustand';
import type { CoreEvent, SessionInfo } from '@jafari-nexus/shared-types';

import { createTerm, getTerm, terminalOptions, writeFrame } from '../features/terminal/registry';
import { isMultiline, sanitizeTitle } from '../features/terminal/sanitize';
import { api } from '../ipc/api';
import { describeError } from '../ipc/errors';
import { useSettings } from './settings';
import { toast } from './toasts';
import { currentTheme } from '../app/theme';

export interface Tab {
  id: string;
  info: SessionInfo;
  /** Title from the shell (OSC 0/2), sanitised; falls back to the shell name. */
  remoteTitle: string | null;
}

export interface PasteRequest {
  sessionId: string;
  text: string;
}

interface SessionsState {
  tabs: Tab[];
  activeId: string | null;
  opening: boolean;
  paste: PasteRequest | null;
  openLocal: (shellId?: string | null) => Promise<void>;
  close: (id: string) => Promise<void>;
  activate: (id: string) => void;
  cycle: (delta: 1 | -1) => void;
  applyEvent: (event: CoreEvent) => void;
  requestPaste: (sessionId: string, text: string) => void;
  resolvePaste: (accept: boolean) => void;
}

export function tabTitle(tab: Tab): string {
  return tab.remoteTitle || tab.info.title;
}

export const useSessions = create<SessionsState>((set, get) => ({
  tabs: [],
  activeId: null,
  opening: false,
  paste: null,

  openLocal: async (shellId) => {
    set({ opening: true });
    const settings = useSettings.getState().settings;
    const terminal = settings?.terminal;
    const preferred = shellId ?? (terminal?.defaultShell || null);
    // Frames can arrive before the call returns the session id: buffer them.
    let ready: ((frame: ArrayBuffer) => void) | null = null;
    const early: ArrayBuffer[] = [];
    try {
      const info = await api.sessionOpenLocal(preferred, 100, 30, (frame) =>
        ready ? ready(frame) : early.push(frame),
      );
      const handle = createTerm(
        info.id,
        terminalOptions(terminal ?? DEFAULT_TERMINAL, currentTheme()),
        termHooks(info.id),
      );
      const ack = (n: number) => void api.streamAck(info.id, n).catch(() => {});
      ready = (frame) => writeFrame(handle, frame, ack);
      early.forEach((f) => ready!(f));
      set((s) => ({
        tabs: [...s.tabs, { id: info.id, info, remoteTitle: null }],
        activeId: info.id,
      }));
    } catch (e) {
      toast.error(`Не удалось открыть терминал: ${describeError(e)}`);
    } finally {
      set({ opening: false });
    }
  },

  close: async (id) => {
    try {
      await api.sessionClose(id);
    } catch (e) {
      // Already gone in the core: still drop the tab.
      if ((e as { code?: string }).code !== 'not_found') toast.error(describeError(e));
    }
    removeTab(id);
  },

  activate: (id) => set({ activeId: id }),

  cycle: (delta) => {
    const { tabs, activeId } = get();
    if (tabs.length < 2) return;
    const i = tabs.findIndex((t) => t.id === activeId);
    const next = tabs[(i + delta + tabs.length) % tabs.length];
    if (next) set({ activeId: next.id });
  },

  applyEvent: (event) => {
    if (event.type === 'sessionChanged') {
      const { session } = event;
      const tab = get().tabs.find((t) => t.id === session.id);
      if (!tab) return;
      if (session.state === 'disconnected' && tab.info.state !== 'disconnected') {
        const code = session.exit?.code ?? '?';
        getTerm(session.id)?.term.write(
          `\r\n\x1b[2m[процесс завершён, код ${code} — Ctrl+Shift+W закрывает вкладку]\x1b[0m\r\n`,
        );
      }
      set((s) => ({
        tabs: s.tabs.map((t) => (t.id === session.id ? { ...t, info: session } : t)),
      }));
    } else if (event.type === 'sessionClosed') {
      removeTab(event.id);
    }
  },

  requestPaste: (sessionId, text) => set({ paste: { sessionId, text } }),
  resolvePaste: (accept) => {
    const req = get().paste;
    set({ paste: null });
    if (accept && req) getTerm(req.sessionId)?.term.paste(req.text);
    if (req) getTerm(req.sessionId)?.term.focus();
  },
}));

function removeTab(id: string) {
  getTerm(id)?.dispose();
  useSessions.setState((s) => {
    const idx = s.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return s;
    const tabs = s.tabs.filter((t) => t.id !== id);
    const activeId =
      s.activeId === id ? (tabs[Math.min(idx, tabs.length - 1)]?.id ?? null) : s.activeId;
    return { tabs, activeId };
  });
}

const DEFAULT_TERMINAL = {
  fontSize: 13,
  fontFamily: '',
  scrollback: 5000,
  cursorBlink: true,
  copyOnSelect: false,
  confirmMultilinePaste: true,
  defaultShell: '',
};

function termHooks(sessionId: string) {
  return {
    onTitle: (raw: string) => {
      const title = sanitizeTitle(raw);
      useSessions.setState((s) => ({
        tabs: s.tabs.map((t) => (t.id === sessionId ? { ...t, remoteTitle: title || null } : t)),
      }));
    },
    onInputError: (e: unknown) => {
      // Input after the shell exited is expected to fail; stay quiet then.
      const tab = useSessions.getState().tabs.find((t) => t.id === sessionId);
      if (tab?.info.state === 'connected') toast.error(describeError(e));
    },
    onAppKey: (e: KeyboardEvent) => isAppChord(e),
    onPaste: (text: string) => !needsPasteConfirmation(sessionId, text),
    onSelection: (text: string) => {
      if (useSettings.getState().settings?.terminal.copyOnSelect) {
        void navigator.clipboard?.writeText(text).catch(() => {});
      }
    },
  };
}

/** Asks first if the setting is on and the text has line breaks. */
function needsPasteConfirmation(sessionId: string, text: string): boolean {
  const confirm = useSettings.getState().settings?.terminal.confirmMultilinePaste ?? true;
  if (confirm && isMultiline(text)) {
    useSessions.getState().requestPaste(sessionId, text);
    return true;
  }
  return false;
}

/** Paste from the app (Ctrl+Shift+V) with the same guard as a native paste. */
export function pasteInto(sessionId: string, text: string) {
  if (!needsPasteConfirmation(sessionId, text)) getTerm(sessionId)?.term.paste(text);
}

/** Set by the shortcuts layer; lets xterm hand app chords back to the app. */
let isAppChord: (e: KeyboardEvent) => boolean = () => false;
export function setAppChordFilter(f: (e: KeyboardEvent) => boolean) {
  isAppChord = f;
}
