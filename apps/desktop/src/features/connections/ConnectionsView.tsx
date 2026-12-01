import { ArrowLeftRight, FolderTree, History, Server, ShieldCheck } from 'lucide-react';

import { PageHeader } from '../../components/PageHeader';
import { SegmentedTabs } from '../../shared/ui/segmented-tabs';
import { useUi } from '../../stores/ui';
import { GroupsPanel } from './GroupsPanel';
import { HistoryPanel } from './HistoryPanel';
import { KnownHostsPanel } from './KnownHostsPanel';
import { ServersPanel } from './ServersPanel';
import { TunnelsPanel } from './TunnelsPanel';

const TABS = [
  { value: 'servers', label: 'Серверы', icon: Server },
  { value: 'groups', label: 'Группы', icon: FolderTree },
  { value: 'tunnels', label: 'Туннели', icon: ArrowLeftRight },
  { value: 'known', label: 'Known hosts', icon: ShieldCheck },
  { value: 'history', label: 'История', icon: History },
] as const;

type TabId = (typeof TABS)[number]['value'];

export function ConnectionsView() {
  const stored = useUi((s) => s.connectionsTab);
  const tab: TabId = TABS.some((t) => t.value === stored) ? (stored as TabId) : 'servers';
  const setTab = (t: TabId) => useUi.setState({ connectionsTab: t });
  return (
    <>
      <PageHeader
        title="Подключения"
        actions={
          <SegmentedTabs
            aria-label="Раздел подключений"
            items={TABS}
            value={tab}
            onChange={setTab}
            compact
            collapsible={false}
          />
        }
      />
      <div className="flex-1 overflow-auto px-6 py-6">
        {tab === 'servers' && <ServersPanel />}
        {tab === 'groups' && <GroupsPanel />}
        {tab === 'tunnels' && <TunnelsPanel />}
        {tab === 'known' && <KnownHostsPanel />}
        {tab === 'history' && <HistoryPanel />}
      </div>
    </>
  );
}
