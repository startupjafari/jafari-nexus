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
import { Choice } from '../../components/Choice';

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
            <Choice
              label="SSH-сессия для SFTP"
              className="min-w-64"
              value={browser?.sessionId ?? ''}
              onChange={(sid) => (sid ? void openFor(sid) : void closeBrowser())}
              options={[
                { value: '', label: '— выберите SSH-сессию —' },
                ...sessions.map((s) => ({
                  value: s.id,
                  disabled: s.state !== 'connected',
                  label: `${s.title}${s.kind.type === 'ssh' ? ` (${s.kind.username}@${s.kind.host})` : ''}${s.state !== 'connected' ? ' — не подключена' : ''}`,
                })),
              ]}
            />
          </div>
        }
      />
      {disconnected && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-warning/40 bg-warning/10 px-6 py-1.5 text-[13px]"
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
