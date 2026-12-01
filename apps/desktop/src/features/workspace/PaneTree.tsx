import { useRef } from 'react';
import { Globe, Loader2, Play } from 'lucide-react';

import { Button } from '../../components/Button';
import { useLayout } from '../../stores/layout';
import { useSessions } from '../../stores/sessions';
import { SessionBanner } from '../terminal/SessionBanner';
import { TerminalPane } from '../terminal/TerminalPane';
import { SearchBar } from '../terminal/SearchBar';
import { useBroadcast } from '../../stores/broadcast';
import { useUi } from '../../stores/ui';
import { leaves, type Node, type TabState } from './layout';
import { specLabel } from './titles';

/** Renders one tab's split tree. */
export function PaneTree({ tab }: { tab: TabState }) {
  const multi = leaves(tab.root).length > 1;
  return <NodeView tab={tab} node={tab.root} path={[]} multi={multi} />;
}

function NodeView({
  tab,
  node,
  path,
  multi,
}: {
  tab: TabState;
  node: Node;
  path: number[];
  multi: boolean;
}) {
  if (node.type === 'leaf') return <PaneView tab={tab} paneId={node.paneId} multi={multi} />;
  const row = node.direction === 'row';
  return (
    <div className={`flex h-full min-h-0 w-full min-w-0 ${row ? 'flex-row' : 'flex-col'}`}>
      {node.children.map((child, i) => (
        <div key={i} className="contents">
          {i > 0 && <Splitter tab={tab} path={path} index={i} sizes={node.sizes} row={row} />}
          <div className="relative min-h-0 min-w-0" style={{ flex: `${node.sizes[i]} 1 0` }}>
            <NodeView tab={tab} node={child} path={[...path, i]} multi={multi} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Drag handle between two siblings; moves the boundary between them. */
function Splitter({
  tab,
  path,
  index,
  sizes,
  row,
}: {
  tab: TabState;
  path: number[];
  index: number;
  sizes: number[];
  row: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const setSizes = useLayout((s) => s.setSizes);
  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label="Граница панелей"
      className={`shrink-0 bg-border hover:bg-primary ${row ? 'w-1 cursor-col-resize' : 'h-1 cursor-row-resize'}`}
      onPointerDown={(e) => {
        const container = ref.current?.parentElement;
        if (!container) return;
        e.preventDefault();
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        const box = container.getBoundingClientRect();
        const total = row ? box.width : box.height;
        const start = row ? e.clientX : e.clientY;
        const base = [...sizes];
        const pair = base[index - 1]! + base[index]!;
        const move = (ev: PointerEvent) => {
          const delta = ((row ? ev.clientX : ev.clientY) - start) / total;
          const left = Math.min(pair - 0.1, Math.max(0.1, base[index - 1]! + delta));
          const next = [...base];
          next[index - 1] = left;
          next[index] = pair - left;
          setSizes(tab.id, path, next);
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }}
    />
  );
}

function PaneView({ tab, paneId, multi }: { tab: TabState; paneId: string; multi: boolean }) {
  const pane = useLayout((s) => s.layout.panes[paneId]);
  const isActiveTab = useLayout((s) => s.layout.activeTab === tab.id);
  const starting = useLayout((s) => !!s.starting[paneId]);
  const { focusPane, startPane } = useLayout();
  const session = useSessions((s) => (pane?.sessionId ? s.sessions[pane.sessionId] : undefined));
  const broadcast = useBroadcast((s) => !!pane?.sessionId && s.ids.includes(pane.sessionId));
  const searching = useUi((s) => !!pane?.sessionId && s.search === pane.sessionId);
  if (!pane) return null;
  const focused = isActiveTab && tab.activePane === paneId;
  const border = broadcast
    ? 'border-2 border-warning'
    : multi
      ? `border ${focused ? 'border-primary/70' : 'border-transparent'}`
      : '';

  return (
    <div
      className={`absolute inset-0 flex flex-col ${border}`}
      data-broadcast={broadcast || undefined}
      onMouseDownCapture={() => !focused && focusPane(paneId)}
      data-pane={paneId}
    >
      {session ? (
        <>
          <SessionBanner session={session} />
          <div className="relative min-h-0 flex-1">
            <TerminalPane key={session.id} sessionId={session.id} focused={focused && !searching} />
            {searching && <SearchBar sessionId={session.id} />}
          </div>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-terminal text-muted-foreground">
          {starting ? (
            <>
              <Loader2 size={22} className="animate-spin text-primary" />
              <p className="text-sm">Запуск {specLabel(pane.spec)}…</p>
            </>
          ) : (
            <>
              <span className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <Globe size={22} />
              </span>
              <div className="flex flex-col items-center gap-0.5">
                <p className="text-sm font-semibold text-foreground">
                  {pane.spec.type === 'ssh' ? specLabel(pane.spec) : 'Сессия не запущена'}
                </p>
                <p className="text-xs">
                  {pane.spec.type === 'ssh' ? 'SSH-сессия не подключена' : 'Локальный терминал'}
                </p>
              </div>
              <Button
                variant="primary"
                icon={<Play size={13} />}
                autoFocus={focused}
                onClick={() => {
                  focusPane(paneId);
                  void startPane(paneId);
                }}
              >
                {pane.spec.type === 'ssh' ? 'Подключить' : 'Запустить'}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
