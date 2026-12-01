import { useState } from 'react';

import { PageHeader } from '../../components/PageHeader';
import { GroupsPanel } from './GroupsPanel';
import { KnownHostsPanel } from './KnownHostsPanel';
import { ServersPanel } from './ServersPanel';
import { TunnelsPanel } from './TunnelsPanel';

const TABS = [
  { id: 'servers', label: 'Серверы' },
  { id: 'groups', label: 'Группы' },
  { id: 'tunnels', label: 'Туннели' },
  { id: 'known', label: 'Known hosts' },
] as const;

type TabId = (typeof TABS)[number]['id'];

export function ConnectionsView() {
  const [tab, setTab] = useState<TabId>('servers');
  return (
    <>
      <PageHeader
        title="Подключения"
        actions={
          <div role="tablist" aria-label="Раздел подключений" className="flex gap-1">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`h-8 rounded px-3 text-[13px] ${
                  tab === t.id
                    ? 'bg-accent-soft text-accent'
                    : 'text-muted hover:bg-surface-2 hover:text-fg'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        }
      />
      <div className="flex-1 overflow-auto px-6 py-5">
        {tab === 'servers' && <ServersPanel />}
        {tab === 'groups' && <GroupsPanel />}
        {tab === 'tunnels' && <TunnelsPanel />}
        {tab === 'known' && <KnownHostsPanel />}
      </div>
    </>
  );
}
