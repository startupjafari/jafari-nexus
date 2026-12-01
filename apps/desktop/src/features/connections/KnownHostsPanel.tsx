import { useEffect, useState } from 'react';
import { Download, FolderOpen, ShieldCheck, Trash2 } from 'lucide-react';

import { confirmDestructive } from '../../app/confirm';
import { Button, IconButton } from '../../components/Button';
import { TextInput } from '../../components/Field';
import { api } from '../../ipc/api';
import { openFile } from '../../ipc/dialog';
import { describeError } from '../../ipc/errors';
import { useProfiles } from '../../stores/profiles';
import { toast } from '../../stores/toasts';
import { EmptyState } from '../../shared/ui/empty-state';
import { Badge } from '../../shared/ui/badge';

export function KnownHostsPanel() {
  const { knownHosts, loadKnownHosts } = useProfiles();
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    loadKnownHosts().catch((e) => toast.error(describeError(e)));
  }, [loadKnownHosts]);

  // Picking only fills the field: importing trusts keys, so it stays a separate click.
  async function browse() {
    setPicking(true);
    try {
      let defaultPath = path.trim();
      if (!defaultPath) {
        const home = await api.localHome().catch(() => null);
        if (home) defaultPath = `${home.replace(/[\\/]+$/, '')}/.ssh/known_hosts`;
      }
      const picked = await openFile({ title: 'Файл known_hosts для импорта', defaultPath });
      if (picked) setPath(picked);
    } catch (e) {
      toast.error(describeError(e));
    } finally {
      setPicking(false);
    }
  }

  async function importFile() {
    setBusy(true);
    try {
      const r = await api.knownHostsImport(path.trim() || null);
      const skipped = r.stats.skippedHashed + r.stats.skippedPatterns + r.stats.skippedMarkers;
      toast.success(
        `Импорт из ${r.path}: добавлено ${r.added}, уже было ${r.alreadyKnown}` +
          (skipped ? `, пропущено ${skipped} (хэшированные имена, шаблоны, @-метки)` : '') +
          (r.stats.invalid ? `, ошибок ${r.stats.invalid}` : ''),
      );
    } catch (e) {
      toast.error(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <p className="text-xs text-muted-foreground">
        Ключи серверов, которым вы доверяете. Новый ключ никогда не принимается автоматически; при
        смене ключа подключение блокируется, пока старый ключ не удалён здесь.
      </p>
      <div className="flex items-center gap-2">
        <TextInput
          aria-label="Путь к known_hosts"
          className="w-96 font-mono"
          placeholder="~/.ssh/known_hosts (по умолчанию)"
          value={path}
          onChange={(e) => setPath(e.target.value)}
        />
        <Button
          icon={<FolderOpen size={14} />}
          busy={picking}
          title="Выбрать файл known_hosts"
          onClick={() => void browse()}
        >
          Выбрать…
        </Button>
        <Button icon={<Download size={14} />} busy={busy} onClick={() => void importFile()}>
          Импортировать
        </Button>
      </div>
      {knownHosts.length === 0 ? (
        <EmptyState
          icon={<ShieldCheck size={22} />}
          title="Доверенных ключей пока нет"
          description="Ключ сервера попадает сюда, когда вы подтверждаете его отпечаток при первом подключении, или импортом из ~/.ssh/known_hosts."
        />
      ) : (
        <div className="overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
          <table className="w-full border-separate border-spacing-0 text-[13px]">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="border-b border-border px-4 py-2.5 font-medium">Хост</th>
                <th className="border-b border-border px-4 py-2.5 font-medium">Алгоритм</th>
                <th className="border-b border-border px-4 py-2.5 font-medium">Отпечаток SHA256</th>
                <th className="border-b border-border px-4 py-2.5 font-medium">Источник</th>
                <th className="border-b border-border px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {knownHosts.map((k) => (
                <tr
                  key={k.id}
                  className="transition-colors hover:bg-muted/50 [&:last-child>td]:border-b-0"
                >
                  <td
                    className="border-b border-border px-4 py-2.5 font-mono text-xs"
                    data-selectable
                  >
                    {k.host}
                    {k.port !== 22 && `:${k.port}`}
                  </td>
                  <td className="border-b border-border px-4 py-2.5 text-xs text-muted-foreground">
                    {k.algorithm}
                  </td>
                  <td
                    className="max-w-80 truncate border-b border-border px-4 py-2.5 font-mono text-xs"
                    title={k.fingerprint}
                    data-selectable
                  >
                    {k.fingerprint}
                  </td>
                  <td className="border-b border-border px-4 py-2.5 text-xs text-muted-foreground">
                    <Badge variant={k.source === 'imported' ? 'secondary' : 'success'}>
                      {k.source === 'imported' ? 'импорт' : 'подтверждён'}
                    </Badge>
                  </td>
                  <td className="border-b border-border px-3 py-1.5 text-right">
                    <IconButton
                      label={`Удалить ключ ${k.host}`}
                      icon={<Trash2 size={14} />}
                      className="hover:bg-destructive/10 hover:text-destructive"
                      onClick={async () => {
                        try {
                          const host = `${k.host}${k.port !== 22 ? `:${k.port}` : ''}`;
                          const yes = await confirmDestructive({
                            title: `Удалить ключ ${host}?`,
                            message:
                              'При следующем подключении отпечаток сервера придётся сверить заново.',
                            action: 'Удалить',
                          });
                          if (yes) await api.knownHostDelete(k.id);
                        } catch (e) {
                          toast.error(describeError(e));
                        }
                      }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
