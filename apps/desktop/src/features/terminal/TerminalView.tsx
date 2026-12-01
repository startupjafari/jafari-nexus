import { Plus, SquareTerminal } from 'lucide-react';

import { SHORTCUT_LABELS } from '../../app/shortcuts';
import { Button } from '../../components/Button';
import { activeTab } from '../workspace/layout';
import { PaneTree } from '../workspace/PaneTree';
import { TabBar } from '../workspace/TabBar';
import { useLayout } from '../../stores/layout';
import { PasteConfirm } from './PasteConfirm';
import { BroadcastBar } from '../broadcast/Broadcast';

export function TerminalView() {
  const layout = useLayout((s) => s.layout);
  const newTab = useLayout((s) => s.newTab);
  const tab = activeTab(layout);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TabBar />
      <BroadcastBar />
      <div className="relative min-h-0 flex-1">
        {!tab ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
            <SquareTerminal size={36} className="text-muted-foreground/70" />
            <p>Нет открытых вкладок</p>
            <Button
              variant="primary"
              icon={<Plus size={14} />}
              onClick={() => void newTab({ type: 'local', shellId: null })}
            >
              Открыть терминал
            </Button>
            <p className="text-xs text-muted-foreground/70">
              {SHORTCUT_LABELS.newTerminal} · разделить {SHORTCUT_LABELS.splitRight} /{' '}
              {SHORTCUT_LABELS.splitDown} · панели {SHORTCUT_LABELS.focusPane}
            </p>
          </div>
        ) : (
          <div role="tabpanel" aria-label="Панели вкладки" className="absolute inset-0">
            <PaneTree key={tab.id} tab={tab} />
          </div>
        )}
      </div>
      <PasteConfirm />
    </div>
  );
}
