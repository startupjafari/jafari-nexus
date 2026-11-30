import { useEffect, useState } from 'react';
import { Globe, Plus, SquareTerminal, X } from 'lucide-react';
import type { ShellSpec } from '@jafari-nexus/shared-types';

import { Button, IconButton } from '../../components/Button';
import { api } from '../../ipc/api';
import { tabTitle, useSessions } from '../../stores/sessions';
import { PasteConfirm } from './PasteConfirm';
import { SessionBanner } from './SessionBanner';
import { TerminalPane } from './TerminalPane';

const STATE_DOT: Record<string, string> = {
  connected: 'bg-success',
  connecting: 'bg-warning',
  reconnecting: 'bg-warning',
  disconnected: 'bg-faint',
  error: 'bg-danger',
  closing: 'bg-faint',
  idle: 'bg-faint',
};

export function TerminalView() {
  const { tabs, activeId, opening, openLocal, close, activate } = useSessions();
  const [shells, setShells] = useState<ShellSpec[]>([]);
  const activeTab = tabs.find((t) => t.id === activeId) ?? null;

  useEffect(() => {
    api.shellsList().then(setShells, () => setShells([]));
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-end gap-1 border-b border-border bg-surface px-2">
        <div
          role="tablist"
          aria-label="Терминалы"
          className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto"
        >
          {tabs.map((tab) => {
            const active = tab.id === activeId;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => activate(tab.id)}
                onAuxClick={(e) => e.button === 1 && void close(tab.id)}
                className={`group flex h-8 max-w-56 min-w-0 cursor-default items-center gap-2 rounded-t-md border border-b-0 px-3 text-[13px] ${
                  active
                    ? 'border-border bg-[var(--nx-terminal-bg)] text-fg'
                    : 'border-transparent text-muted hover:bg-surface-2 hover:text-fg'
                }`}
              >
                {tab.info.kind.type === 'ssh' ? (
                  <Globe size={12} className="shrink-0 text-accent" aria-label="SSH" />
                ) : (
                  <SquareTerminal
                    size={12}
                    className="shrink-0 text-muted"
                    aria-label="Локальный"
                  />
                )}
                <span
                  className={`size-1.5 shrink-0 rounded-full ${STATE_DOT[tab.info.state] ?? 'bg-faint'}`}
                  title={tab.info.state}
                />
                <span className="truncate" title={tabTitle(tab)}>
                  {tabTitle(tab)}
                </span>
                <button
                  type="button"
                  aria-label={`Закрыть «${tabTitle(tab)}»`}
                  title="Закрыть (Ctrl+Shift+W)"
                  onClick={(e) => {
                    e.stopPropagation();
                    void close(tab.id);
                  }}
                  className="rounded p-0.5 text-faint opacity-0 group-hover:opacity-100 hover:bg-surface-3 hover:text-fg aria-[selected=true]:opacity-100"
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
        <div className="flex items-center gap-1 pb-1">
          <IconButton
            label="Новый терминал (Ctrl+Shift+T)"
            icon={<Plus size={15} />}
            busy={opening}
            onClick={() => void openLocal()}
          />
          {shells.length > 1 && (
            <select
              aria-label="Открыть shell"
              value=""
              onChange={(e) => {
                if (e.target.value) void openLocal(e.target.value);
              }}
              className="h-7 rounded border border-border bg-surface-2 px-1.5 text-xs text-muted hover:text-fg"
            >
              <option value="">Shell…</option>
              {shells.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        {tabs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-muted">
            <SquareTerminal size={36} className="text-faint" />
            <p>Нет открытых терминалов</p>
            <Button
              variant="primary"
              icon={<Plus size={14} />}
              busy={opening}
              onClick={() => void openLocal()}
            >
              Открыть терминал
            </Button>
            <p className="text-xs text-faint">Ctrl+Shift+T</p>
          </div>
        ) : (
          activeTab && (
            <div role="tabpanel" className="absolute inset-0 flex flex-col">
              <SessionBanner key={activeTab.id} tab={activeTab} />
              <div className="relative min-h-0 flex-1">
                <TerminalPane key={activeTab.id} sessionId={activeTab.id} focused />
              </div>
            </div>
          )
        )}
      </div>
      <PasteConfirm />
    </div>
  );
}
