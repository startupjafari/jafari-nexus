import { PageHeader } from '../../components/PageHeader';
import { useUi } from '../../stores/ui';
import { GroupsPanel } from './GroupsPanel';
import { HistoryPanel } from './HistoryPanel';
import { KnownHostsPanel } from './KnownHostsPanel';
import { ServersPanel } from './ServersPanel';
import { TunnelsPanel } from './TunnelsPanel';

const TABS = [
  { id: 'servers', label: 'Серверы' },
  { id: 'groups', label: 'Группы' },
  { id: 'tunnels', label: 'Туннели' },
  { id: 'known', label: 'Known hosts' },
  { id: 'history', label: 'История' },
] as const;

type TabId = (typeof TABS)[number]['id'];

export function ConnectionsView() {
  const stored = useUi((s) => s.connectionsTab);
  const tab: TabId = TABS.some((t) => t.id === stored) ? (stored as TabId) : 'servers';
  const setTab = (t: TabId) => useUi.setState({ connectionsTab: t });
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
        {tab === 'history' && <HistoryPanel />}
      </div>
    </>
  );
}
