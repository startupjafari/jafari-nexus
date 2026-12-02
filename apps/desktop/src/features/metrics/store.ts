import { create } from 'zustand';
import { getCurrentWindow } from '@tauri-apps/api/window';

import { api } from '../../ipc/api';
import { useLayout } from '../../stores/layout';
import { useSessions } from '../../stores/sessions';
import { useUi } from '../../stores/ui';
import { activePane, activeTab, type LayoutState } from '../workspace/layout';
import {
  parseInfo,
  parseMetrics,
  parseTop,
  toSample,
  type HostInfo,
  type ProcessRow,
  type RawSample,
  type Sample,
} from './parse';

/**
 * Host metrics without an agent (ADR-0020): the active tab's SSH session is
 * probed every few seconds on its own exec channel (`session_host_probe`), the
 * shell is untouched. Only the active tab is probed, and nothing while the
 * window is hidden or minimised. The last snapshot of every server is kept
 * (localStorage) for the Домой page, which shows it with its age.
 */

export const POLL_MS = 4000;
/** History kept per session: 15 minutes. */
export const HISTORY_MS = 15 * 60 * 1000;

export interface HostMetrics {
  /** Newest last; at most `HISTORY_MS` back. */
  samples: Sample[];
  /** Counters of the previous probe (CPU and network rates). */
  raw: RawSample | null;
  info: HostInfo | null;
  /** One network round trip (exec channel open), ms. */
  rttMs: number | null;
  /** The last probe failed (host busy, channel refused): chips show «—». */
  failed: boolean;
  top: { at: number; rows: ProcessRow[] } | null;
}

/** What the Домой page knows about a server it is not connected to now. */
export interface KnownHost {
  at: number;
  sample: Sample | null;
  info: HostInfo | null;
}

interface MetricsState {
  bySession: Record<string, HostMetrics>;
  /** Last known per profile id (persisted). */
  byProfile: Record<string, KnownHost>;
  /** The session being probed now, or null. */
  target: string | null;
  /** Loads the five busiest processes of `sessionId` (the chip popover). */
  loadTop: (sessionId: string) => Promise<void>;
}

const KNOWN_KEY = 'jafari-terminal.metrics.known';

function loadKnown(): Record<string, KnownHost> {
  try {
    const v = localStorage.getItem(KNOWN_KEY);
    const parsed = v ? (JSON.parse(v) as unknown) : null;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, KnownHost>) : {};
  } catch {
    return {};
  }
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function saveKnown(known: Record<string, KnownHost>) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KNOWN_KEY, JSON.stringify(known));
    } catch {
      // Storage full or unavailable: the Домой page shows less, nothing breaks.
    }
  }, 1000);
}

const EMPTY_METRICS: HostMetrics = {
  samples: [],
  raw: null,
  info: null,
  rttMs: null,
  failed: false,
  top: null,
};

export const useMetrics = create<MetricsState>((set, get) => ({
  bySession: {},
  byProfile: loadKnown(),
  target: null,
  loadTop: async (sessionId) => {
    try {
      const probe = await api.sessionHostProbe(sessionId, 'top');
      const rows = parseTop(probe.output);
      const cur = get().bySession[sessionId] ?? EMPTY_METRICS;
      set({
        bySession: { ...get().bySession, [sessionId]: { ...cur, top: { at: Date.now(), rows } } },
      });
    } catch {
      // No `ps` or the session went away: the popover shows «—».
    }
  },
}));

/** The newest sample of a session, or null. */
export function latest(m: HostMetrics | undefined): Sample | null {
  return m?.samples[m.samples.length - 1] ?? null;
}

/** The profile id behind an SSH session, or null (local shells, unknown ids). */
export function profileOf(sessionId: string): string | null {
  const kind = useSessions.getState().sessions[sessionId]?.kind;
  return kind?.type === 'ssh' ? kind.profileId : null;
}

/** The session the active tab shows: an SFTP tab's, or the focused pane's. */
export function activeTabSession(layout: LayoutState): string | null {
  const tab = activeTab(layout);
  if (tab?.kind === 'sftp') return tab.sessionId;
  return activePane(layout)?.sessionId ?? null;
}

/** The session the status bar should probe now, or null. */
function wantedTarget(): string | null {
  if (useUi.getState().view !== 'terminals') return null;
  const id = activeTabSession(useLayout.getState().layout);
  if (!id) return null;
  const s = useSessions.getState().sessions[id];
  return s?.kind.type === 'ssh' && s.state === 'connected' ? id : null;
}

async function minimised(): Promise<boolean> {
  if (typeof document !== 'undefined' && document.hidden) return true;
  try {
    return await getCurrentWindow().isMinimized();
  } catch {
    return false;
  }
}

/** Sessions whose `info` probe has run (once per session, even when it failed). */
const infoAsked = new Set<string>();

/** The session's entry as it is now (a `loadTop` may have landed meanwhile). */
const entry = (sessionId: string): HostMetrics =>
  useMetrics.getState().bySession[sessionId] ?? EMPTY_METRICS;

async function probeOnce(sessionId: string): Promise<void> {
  let info = entry(sessionId).info;
  if (!info && !infoAsked.has(sessionId)) {
    infoAsked.add(sessionId);
    try {
      info = parseInfo((await api.sessionHostProbe(sessionId, 'info')).output);
    } catch {
      info = null;
    }
  }
  // The session ended while the probe ran: nothing to keep.
  const alive = () => !!useSessions.getState().sessions[sessionId];
  try {
    const probe = await api.sessionHostProbe(sessionId, 'metrics');
    if (!alive()) return;
    const cur = entry(sessionId);
    const raw = parseMetrics(probe.output, Date.now());
    const sample = toSample(raw, cur.raw);
    const from = raw.at - HISTORY_MS;
    const samples = [...cur.samples.filter((s) => s.at >= from), sample];
    const next: HostMetrics = { ...cur, samples, raw, info, rttMs: probe.rttMs, failed: false };
    const bySession = { ...useMetrics.getState().bySession, [sessionId]: next };
    const profileId = profileOf(sessionId);
    if (profileId) {
      // The first probe has no CPU/network rate yet: keep the previous ones.
      const prev = useMetrics.getState().byProfile[profileId]?.sample;
      const merged: Sample =
        sample.cpu === null && prev
          ? { ...sample, cpu: prev.cpu, rx: prev.rx, tx: prev.tx }
          : sample;
      const byProfile = {
        ...useMetrics.getState().byProfile,
        [profileId]: { at: raw.at, sample: merged, info },
      };
      useMetrics.setState({ bySession, byProfile });
      saveKnown(byProfile);
    } else {
      useMetrics.setState({ bySession });
    }
  } catch {
    // Busy host, refused channel, session gone: chips show «—», nothing logged.
    if (!alive()) return;
    const bySession = {
      ...useMetrics.getState().bySession,
      [sessionId]: { ...entry(sessionId), info, failed: true },
    };
    useMetrics.setState({ bySession });
  }
}

/**
 * Starts probing the active tab's SSH session; returns the stop function.
 * Called once per main window (`App`).
 */
export function startMetricsPolling(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  /** Asked to run while a probe was in flight: run again right after it. */
  let again = false;
  let stopped = false;

  const tick = async () => {
    timer = undefined;
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      const target = wantedTarget();
      if (useMetrics.getState().target !== target) useMetrics.setState({ target });
      if (target && !(await minimised())) await probeOnce(target);
    } finally {
      running = false;
    }
    if (stopped) return;
    if (again) {
      again = false;
      void tick();
    } else {
      timer = setTimeout(() => void tick(), POLL_MS);
    }
  };

  /** Probe now (the target changed, the window came back). */
  const kick = () => {
    clearTimeout(timer);
    void tick();
  };
  const retarget = () => {
    if (useMetrics.getState().target !== wantedTarget()) kick();
  };
  const onVisible = () => {
    if (!document.hidden) kick();
  };

  // Sessions that ended take their history with them.
  const unSessions = useSessions.subscribe((s, prev) => {
    if (s.sessions !== prev.sessions) {
      const gone = Object.keys(useMetrics.getState().bySession).filter((id) => !s.sessions[id]);
      if (gone.length) {
        const bySession = { ...useMetrics.getState().bySession };
        for (const id of gone) {
          delete bySession[id];
          infoAsked.delete(id);
        }
        useMetrics.setState({ bySession });
      }
    }
    retarget();
  });
  const unLayout = useLayout.subscribe((s, prev) => {
    if (s.layout !== prev.layout) retarget();
  });
  const unUi = useUi.subscribe((s, prev) => {
    if (s.view !== prev.view) retarget();
  });
  document.addEventListener('visibilitychange', onVisible);
  void tick();

  return () => {
    stopped = true;
    clearTimeout(timer);
    unSessions();
    unLayout();
    unUi();
    document.removeEventListener('visibilitychange', onVisible);
  };
}
