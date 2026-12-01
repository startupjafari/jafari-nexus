import { useEffect } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { FolderSync, Unplug } from 'lucide-react';

import { Button } from '../../components/Button';
import { PageHeader } from '../../components/PageHeader';
import { useFiles } from '../../stores/files';
import { useSessions } from '../../stores/sessions';
import { toast } from '../../stores/toasts';
import { FilePanel } from './FilePanel';
import { TransferList } from './TransferList';

export function FilesView() {
  const { browser, disconnected, openFor, reopen, closeBrowser, initLocal } = useFiles();
  const sessions = Object.values(useSessions((s) => s.sessions)).filter(
    (s) => s.kind.type === 'ssh',
  );

  useEffect(() => {
    void initLocal();
    void useFiles
      .getState()
      .loadTransfers()
      .catch(() => {});
  }, [initLocal]);

  // Files dropped from the OS onto the remote panel are uploaded.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    try {
      void getCurrentWebview()
        .onDragDropEvent((event) => {
          if (event.payload.type !== 'drop') return;
          const { x, y } = event.payload.position;
          const el = document.elementFromPoint(x / devicePixelRatio, y / devicePixelRatio);
          if (el?.closest('[data-panel="remote"]') && useFiles.getState().browser) {
            void useFiles.getState().uploadPaths(event.payload.paths);
          } else if (el?.closest('[data-panel="remote"]')) {
            toast.info('Сначала откройте SFTP');
          }
        })
        .then(
          (f) => (unlisten = f),
          () => {},
        );
    } catch {
      // Not running inside Tauri (tests).
    }
    return () => unlisten?.();
  }, []);

  return (
    <>
      <PageHeader
        title="Файлы"
        subtitle="SFTP через подключённую SSH-сессию — без повторного входа"
        actions={
          <div className="flex items-center gap-2">
            <select
              aria-label="SSH-сессия для SFTP"
              value={browser?.sessionId ?? ''}
              onChange={(e) =>
                e.target.value ? void openFor(e.target.value) : void closeBrowser()
              }
              className="h-8 min-w-56 rounded border border-border bg-surface-2 px-2 text-[13px]"
            >
              <option value="">— выберите SSH-сессию —</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id} disabled={s.state !== 'connected'}>
                  {s.title}
                  {s.kind.type === 'ssh' ? ` (${s.kind.username}@${s.kind.host})` : ''}
                  {s.state !== 'connected' ? ' — не подключена' : ''}
                </option>
              ))}
            </select>
          </div>
        }
      />
      {disconnected && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-warning/40 bg-warning-soft px-6 py-1.5 text-[13px]"
        >
          <Unplug size={14} className="text-warning" />
          <span className="flex-1">
            SFTP-соединение потеряно. После переподключения SSH-сессии откройте SFTP заново.
          </span>
          <Button size="sm" icon={<FolderSync size={12} />} onClick={() => void reopen()}>
            Переоткрыть SFTP
          </Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3">
        <div className="flex min-h-0 flex-1 gap-3">
          <FilePanel side="local" title="Этот компьютер" />
          <FilePanel
            side="remote"
            title={browser ? 'Сервер' : 'Сервер (не открыт)'}
            disabled={!browser}
          />
        </div>
        <TransferList />
      </div>
    </>
  );
}
