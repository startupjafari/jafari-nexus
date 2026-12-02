import { useEffect, type ReactNode } from 'react';
import { ArrowDownUp, Network, Radio } from 'lucide-react';
import type {
  SessionInfo,
  SessionState,
  TransferInfo,
  TransferState,
} from '@jafari-terminal/shared-types';

import { showTransfers } from '../features/files/openSftp';
import { activePane, activeTab, type LayoutState } from '../features/workspace/layout';
import { cn } from '../shared/lib/utils';
import { useBroadcast } from '../stores/broadcast';
import { useFiles } from '../stores/files';
import { useLayout } from '../stores/layout';
import { useSessions } from '../stores/sessions';
import { useTunnels } from '../stores/tunnels';
import { useUi } from '../stores/ui';
import { useStatusBar } from './statusBarStore';

/** What the dot next to the session means, for people and screen readers. */
export const SESSION_STATE_TEXT: Record<SessionState, string> = {
  idle: 'не запущена',
  connecting: 'подключение…',
  connected: 'подключена',
  reconnecting: 'переподключение…',
  disconnected: 'отключена',
  error: 'ошибка',
  closing: 'закрывается',
};

const DOT: Record<SessionState, string> = {
  idle: 'bg-muted-foreground/50',
  connecting: 'bg-warning',
  connected: 'bg-success',
  reconnecting: 'bg-warning',
  disconnected: 'bg-muted-foreground/50',
  error: 'bg-destructive',
  closing: 'bg-muted-foreground/50',
};

/** `user@host` (with the port off 22) for SSH, the shell's name for a local terminal. */
export function sessionLabel(info: SessionInfo): string {
  const k = info.kind;
  if (k.type === 'local') return k.shellName;
  return `${k.username}@${k.host}${k.port !== 22 ? `:${k.port}` : ''}`;
}

const ACTIVE_TRANSFER: ReadonlySet<TransferState> = new Set(['queued', 'running', 'conflict']);

/**
 * Transfers still in progress (queued, running, waiting for a name-conflict
 * answer) and how far they are together, by bytes; `percent` is null while
 * no size is known. Null when there are none.
 */
export function transfersSummary(
  transfers: Record<string, TransferInfo>,
): { count: number; percent: number | null } | null {
  let count = 0;
  let size = 0;
  let done = 0;
  for (const t of Object.values(transfers)) {
    if (!ACTIVE_TRANSFER.has(t.state)) continue;
    count += 1;
    if (t.size > 0) {
      size += t.size;
      done += Math.min(t.transferred, t.size);
    }
  }
  if (count === 0) return null;
  return { count, percent: size > 0 ? Math.floor((done / size) * 100) : null };
}

/** The session the active tab shows: its focused pane's, or the one an SFTP tab rides on. */
export function activeTabSession(layout: LayoutState): string | null {
  const tab = activeTab(layout);
  if (tab?.kind === 'sftp') return tab.sessionId;
  return activePane(layout)?.sessionId ?? null;
}

/** Tunnels that are up and forwarding. */
export function runningTunnels(statuses: Record<string, { state: string }>): number {
  return Object.values(statuses).filter((s) => s.state === 'running').length;
}

/**
 * The main window's status bar (task 17): what the active tab is connected
 * to, then what runs in the background — tunnels, SFTP transfers — and the
 * modes that change what typing does (Broadcast) or where output goes (REC).
 * 24 px, `text-xs`; each indicator that leads somewhere is a button.
 * Visibility: `useStatusBar` (View → Строка состояния; off by default on macOS).
 */
export function StatusBar() {
  const visible = useStatusBar((s) => s.visible);
  return visible ? <Bar /> : null;
}

function Bar() {
  const sessionId = useLayout((s) => activeTabSession(s.layout));
  const session = useSessions((s) => (sessionId ? s.sessions[sessionId] : undefined));
  const tunnels = useTunnels((s) => runningTunnels(s.statuses));
  const transfers = useFiles((s) => s.transfers);
  const broadcast = useBroadcast((s) => s.ids.length);
  const transfer = transfersSummary(transfers);

  // Tunnels started with the app report before the window listens: ask once.
  useEffect(() => {
    const t = useTunnels.getState();
    if (t.tunnels.length === 0 && Object.keys(t.statuses).length === 0) t.load().catch(() => {});
  }, []);

  return (
    <footer
      aria-label="Строка состояния"
      className="flex h-6 shrink-0 items-center gap-1 border-t border-border bg-sidebar px-3 text-xs text-muted-foreground select-none"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {session ? (
          <span
            className="flex min-w-0 items-center gap-1.5 px-1"
            title={`${sessionLabel(session)} — ${SESSION_STATE_TEXT[session.state]}`}
          >
            <span aria-hidden className={cn('size-2 shrink-0 rounded-full', DOT[session.state])} />
            <span className="truncate text-foreground">{sessionLabel(session)}</span>
            <span className="sr-only">{SESSION_STATE_TEXT[session.state]}</span>
          </span>
        ) : (
          <span className="px-1">Нет активной сессии</span>
        )}
        {session?.logging && (
          <span
            className="flex items-center gap-1 px-1 font-semibold text-destructive"
            title={`Запись журнала: ${session.logging}`}
          >
            <span aria-hidden className="size-2 rounded-full bg-destructive" />
            REC
          </span>
        )}
        {broadcast > 0 && (
          <Indicator
            icon={<Radio size={12} aria-hidden />}
            title={`Broadcast включён (сессий: ${broadcast}) — изменить`}
            className="font-semibold text-warning-foreground dark:text-warning"
            onClick={() => {
              useUi.getState().setView('terminals');
              useBroadcast.getState().setPicking(true);
            }}
          >
            BROADCAST
          </Indicator>
        )}
      </div>
      {tunnels > 0 && (
        <Indicator
          icon={<Network size={12} aria-hidden />}
          title="Открыть туннели"
          onClick={() => useUi.getState().setView('tunnels')}
        >
          Туннели: {tunnels}
        </Indicator>
      )}
      {transfer && (
        <Indicator
          icon={<ArrowDownUp size={12} aria-hidden />}
          title="Показать очередь передач"
          onClick={showTransfers}
        >
          Передачи: {transfer.count}
          {transfer.percent !== null && ` · ${transfer.percent}\u00a0%`}
        </Indicator>
      )}
    </footer>
  );
}

function Indicator({
  icon,
  title,
  className,
  onClick,
  children,
}: {
  icon: ReactNode;
  title: string;
  className?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        'flex h-5 shrink-0 items-center gap-1 rounded px-1.5 tabular-nums transition-colors hover:bg-muted hover:text-foreground',
        className,
      )}
    >
      {icon}
      {children}
    </button>
  );
}
