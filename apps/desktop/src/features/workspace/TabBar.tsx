import { useEffect, useRef, useState } from 'react';
import {
  Circle,
  Columns2,
  FolderTree,
  Globe,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Rows2,
  SquareArrowOutUpRight,
  SquareTerminal,
  Star,
  X,
} from 'lucide-react';

import { SHORTCUT_LABELS } from '../../app/shortcuts';
import { cn } from '../../shared/lib/utils';
import { MenuButton, type MenuEntry } from '../../components/Menu';
import { api } from '../../ipc/api';
import { useLayout } from '../../stores/layout';
import { useProfiles } from '../../stores/profiles';
import { useSessions } from '../../stores/sessions';
import { useUi } from '../../stores/ui';
import { useFiles } from '../../stores/files';
import { toggleLogging } from '../terminal/logging';
import { GROUP_COLORS } from '../connections/GroupDialog';
import { leaves, type TabState } from './layout';
import { tabTitle } from './titles';
import { WorkspaceMenu } from './WorkspaceMenu';

const STATE_DOT: Record<string, string> = {
  connected: 'bg-success',
  connecting: 'bg-warning',
  reconnecting: 'bg-warning',
  disconnected: 'bg-muted-foreground/50',
  error: 'bg-destructive',
  closing: 'bg-muted-foreground/50',
  idle: 'bg-muted-foreground/50',
};

export function TabBar() {
  const layout = useLayout((s) => s.layout);
  const store = useLayout();
  const sessions = useSessions((s) => s.sessions);
  useSessions((s) => s.remoteTitles); // re-render on title changes
  const profiles = useProfiles((s) => s.profiles);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [shells, setShells] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    api.shellsList().then(setShells, () => setShells([]));
  }, []);
  // Ctrl+Shift+R renames the active tab.
  useEffect(
    () =>
      useUi.subscribe((s, prev) => {
        const active = useLayout.getState().layout.activeTab;
        if (s.renameRequest !== prev.renameRequest && active) setRenaming(active);
      }),
    [],
  );

  const favorites = profiles.filter((p) => p.favorite);
  const newTabItems = (): MenuEntry[] => [
    { heading: 'Локальный терминал' },
    ...shells.map((s) => ({
      label: s.name,
      icon: <SquareTerminal size={13} />,
      onSelect: () => void store.newTab({ type: 'local', shellId: s.id }),
    })),
    ...(favorites.length
      ? [
          'separator' as const,
          { heading: 'Избранные серверы' },
          ...favorites.map((p) => ({
            label: p.name,
            hint: `${p.username}@${p.host}`,
            icon: <Star size={13} />,
            onSelect: () => void store.newTab({ type: 'ssh', profileId: p.id }),
          })),
        ]
      : []),
    'separator',
    {
      label: 'Все серверы…',
      icon: <Globe size={13} />,
      onSelect: () => useUi.getState().setView('connections'),
    },
  ];

  const tabMenu = (tab: TabState): MenuEntry[] => {
    const panes = leaves(tab.root);
    const activeSid = layout.panes[tab.activePane]?.sessionId;
    const session = activeSid ? sessions[activeSid] : undefined;
    const others = layout.tabs.filter((t) => t.id !== tab.id);
    return [
      {
        label: 'Переименовать',
        hint: SHORTCUT_LABELS.renameTab,
        icon: <Pencil size={13} />,
        onSelect: () => setRenaming(tab.id),
      },
      {
        label: tab.pinned ? 'Открепить' : 'Закрепить',
        icon: tab.pinned ? <PinOff size={13} /> : <Pin size={13} />,
        onSelect: () => store.togglePin(tab.id),
      },
      {
        custom: (
          <div
            className="flex items-center gap-1.5 px-3 py-1.5"
            role="group"
            aria-label="Цвет вкладки"
          >
            {[null, ...GROUP_COLORS].map((c) => (
              <button
                key={c ?? 'none'}
                type="button"
                aria-label={c ? `Цвет ${c}` : 'Без цвета'}
                aria-pressed={tab.color === c}
                onClick={() => store.setTabColor(tab.id, c)}
                className={`size-4 rounded-full border ${tab.color === c ? 'border-foreground' : 'border-border'}`}
                style={{ background: c ?? 'transparent' }}
              />
            ))}
          </div>
        ),
      },
      'separator',
      {
        label: 'Разделить вправо',
        hint: SHORTCUT_LABELS.splitRight,
        icon: <Columns2 size={13} />,
        onSelect: () => {
          store.activateTab(tab.id);
          void store.split('row');
        },
      },
      {
        label: 'Разделить вниз',
        hint: SHORTCUT_LABELS.splitDown,
        icon: <Rows2 size={13} />,
        onSelect: () => {
          store.activateTab(tab.id);
          void store.split('column');
        },
      },
      {
        label: 'Активную панель — в новую вкладку',
        icon: <SquareArrowOutUpRight size={13} />,
        disabled: panes.length < 2,
        onSelect: () => store.movePaneToNewTab(tab.activePane),
      },
      ...others.map((o) => ({
        label: `Активную панель — во вкладку «${tabTitle(layout, o)}»`,
        icon: <SquareArrowOutUpRight size={13} />,
        onSelect: () => store.movePaneToTab(tab.activePane, o.id),
      })),
      ...(session
        ? [
            'separator' as const,
            {
              label: session.logging ? 'Остановить запись лога' : 'Записывать лог сессии…',
              icon: (
                <Circle
                  size={13}
                  className={session.logging ? 'fill-destructive text-destructive' : ''}
                />
              ),
              onSelect: () => toggleLogging(session.id),
            },
          ]
        : []),
      ...(session?.kind.type === 'ssh'
        ? [
            'separator' as const,
            {
              label: 'Открыть SFTP для этой сессии',
              icon: <FolderTree size={13} />,
              disabled: session.state !== 'connected',
              onSelect: () => {
                useUi.getState().setView('files');
                void useFiles.getState().openFor(session.id);
              },
            },
          ]
        : []),
      'separator',
      {
        label: 'Закрыть вкладку',
        icon: <X size={13} />,
        danger: true,
        onSelect: () => void store.closeTab(tab.id),
      },
    ];
  };

  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-sidebar px-2">
      <div
        role="tablist"
        aria-label="Вкладки"
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [&::-webkit-scrollbar]:hidden"
      >
        {layout.tabs.map((tab, index) => {
          const active = tab.id === layout.activeTab;
          const pane = layout.panes[tab.activePane];
          const session = pane?.sessionId ? sessions[pane.sessionId] : undefined;
          const title = tabTitle(layout, tab);
          const count = leaves(tab.root).length;
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={active}
              aria-label={title}
              tabIndex={active ? 0 : -1}
              draggable={renaming !== tab.id}
              onDragStart={(e) => {
                setDragging(tab.id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', tab.id);
              }}
              onDragOver={(e) => {
                if (dragging) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                const id = dragging ?? e.dataTransfer.getData('text/plain');
                if (id) store.moveTab(id, index);
                setDragging(null);
              }}
              onDragEnd={() => setDragging(null)}
              onClick={() => store.activateTab(tab.id)}
              onDoubleClick={() => setRenaming(tab.id)}
              onAuxClick={(e) => e.button === 1 && !tab.pinned && void store.closeTab(tab.id)}
              className={cn(
                'group relative flex h-8 max-w-60 min-w-0 shrink-0 cursor-default items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors outline-none focus-visible:ring-4 focus-visible:ring-ring/20',
                active
                  ? 'bg-card text-foreground shadow-sm ring-1 ring-foreground/10'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                dragging === tab.id && 'opacity-50',
              )}
            >
              {tab.color && (
                <span
                  className="absolute right-2.5 bottom-0 left-2.5 h-0.5 rounded-t-full"
                  style={{ background: tab.color }}
                />
              )}
              {tab.pinned && (
                <Pin size={11} className="shrink-0 text-primary" aria-label="Закреплена" />
              )}
              {pane?.spec.type === 'ssh' ? (
                <Globe size={14} className="shrink-0 text-primary" aria-hidden />
              ) : (
                <SquareTerminal size={14} className="shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span
                className={`size-1.5 shrink-0 rounded-full ${session ? (STATE_DOT[session.state] ?? 'bg-muted-foreground/50') : 'bg-muted-foreground/50'}`}
              />
              {renaming === tab.id ? (
                <RenameInput
                  initial={tab.title ?? title}
                  onDone={(value) => {
                    if (value !== null) store.renameTab(tab.id, value);
                    setRenaming(null);
                  }}
                />
              ) : (
                <span className="truncate" title={title}>
                  {title}
                </span>
              )}
              {leaves(tab.root).some((p) => {
                const sid = layout.panes[p]?.sessionId;
                return sid ? !!sessions[sid]?.logging : false;
              }) && (
                <span
                  role="img"
                  aria-label="Идёт запись лога"
                  title="Идёт запись лога"
                  className="rounded-md bg-destructive/15 px-1 text-[9px] font-semibold text-destructive"
                >
                  REC
                </span>
              )}
              {count > 1 && (
                <span className="rounded-md bg-muted px-1.5 text-[10px] text-muted-foreground tabular-nums">
                  {count}
                </span>
              )}
              <MenuButton
                label={`Меню вкладки «${title}»`}
                items={() => tabMenu(tab)}
                className="rounded-md p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-accent hover:text-foreground focus:opacity-100"
              >
                <MoreHorizontal size={12} />
              </MenuButton>
              {!tab.pinned && (
                <button
                  type="button"
                  aria-label={`Закрыть «${title}»`}
                  title={`Закрыть (${SHORTCUT_LABELS.closePane} — панель)`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void store.closeTab(tab.id);
                  }}
                  className="rounded-md p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 group-aria-selected:opacity-100 hover:bg-accent hover:text-foreground"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-1">
        <MenuButton
          label={`Новая вкладка (${SHORTCUT_LABELS.newTerminal} — терминал по умолчанию)`}
          items={newTabItems}
          align="right"
          className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted"
        >
          <Plus size={16} />
        </MenuButton>
        <WorkspaceMenu />
      </div>
    </div>
  );
}

function RenameInput({
  initial,
  onDone,
}: {
  initial: string;
  onDone: (value: string | null) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      aria-label="Название вкладки"
      value={value}
      maxLength={64}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') onDone(value);
        if (e.key === 'Escape') onDone(null);
      }}
      onBlur={() => onDone(value)}
      className="h-6 w-36 rounded-lg border border-primary bg-muted px-1 text-[13px] text-foreground focus:outline-none"
    />
  );
}
