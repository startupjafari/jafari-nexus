import { Network, Plus, SquareTerminal } from 'lucide-react';

import { SHORTCUT_LABELS, useBindings } from '../../app/shortcuts';
import { Button } from '../../components/Button';
import { SftpTabView } from '../files/SftpTab';
import { activeTab } from '../workspace/layout';
import { PaneTree } from '../workspace/PaneTree';
import { TabBar } from '../workspace/TabBar';
import { useLayout } from '../../stores/layout';
import { useUi } from '../../stores/ui';
import { PasteConfirm } from './PasteConfirm';
import { BroadcastBar } from '../broadcast/Broadcast';
import { SnippetsPane } from '../snippets/SnippetsPane';

export function TerminalView() {
  const layout = useLayout((s) => s.layout);
  const newTab = useLayout((s) => s.newTab);
  const tab = activeTab(layout);
  // The hints below show the current bindings.
  useBindings();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TabBar />
      <BroadcastBar />
      {/* The tab's content, with the snippets pane on its right (over it when narrow). */}
      <div className="relative flex min-h-0 flex-1">
        <div className="relative min-h-0 min-w-0 flex-1">
          {!tab ? (
            <div className="flex h-full flex-col items-center justify-center gap-5 p-8 text-center">
              <span className="flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <SquareTerminal size={26} />
              </span>
              <div className="flex max-w-sm flex-col gap-1.5">
                <h2 className="text-lg font-semibold">Нет открытых вкладок</h2>
                <p className="text-sm text-muted-foreground">
                  Откройте локальный терминал или подключитесь к сохранённому серверу.
                </p>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="primary"
                  size="lg"
                  icon={<Plus size={16} />}
                  onClick={() => void newTab({ type: 'local', shellId: null })}
                >
                  Открыть терминал
                </Button>
                <Button
                  size="lg"
                  icon={<Network size={16} />}
                  onClick={() => useUi.getState().setView('servers')}
                >
                  Серверы
                </Button>
              </div>
              <dl className="mt-2 grid grid-cols-[auto_auto] gap-x-4 gap-y-1.5 text-left text-xs text-muted-foreground">
                {[
                  [SHORTCUT_LABELS.newTerminal, 'новый терминал'],
                  [SHORTCUT_LABELS.palette, 'палитра команд'],
                  [
                    `${SHORTCUT_LABELS.splitRight} / ${SHORTCUT_LABELS.splitDown}`,
                    'разделить панель',
                  ],
                ].map(([keys, what]) => (
                  <div key={what} className="contents">
                    <dt className="text-right">
                      <kbd className="rounded-md bg-muted px-1.5 py-0.5 font-sans text-xs text-foreground/80 ring-1 ring-foreground/10">
                        {keys}
                      </kbd>
                    </dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : tab.kind === 'sftp' ? (
            <div role="tabpanel" aria-label="Файлы вкладки" className="absolute inset-0">
              <SftpTabView key={tab.id} tab={tab} />
            </div>
          ) : (
            <div role="tabpanel" aria-label="Панели вкладки" className="absolute inset-0">
              <PaneTree key={tab.id} tab={tab} />
            </div>
          )}
        </div>
        <SnippetsPane />
      </div>
      <PasteConfirm />
    </div>
  );
}
