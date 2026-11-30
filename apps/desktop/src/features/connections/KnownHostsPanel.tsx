import { useEffect, useState } from 'react';
import { Download, Trash2 } from 'lucide-react';

import { Button, IconButton } from '../../components/Button';
import { TextInput } from '../../components/Field';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useProfiles } from '../../stores/profiles';
import { toast } from '../../stores/toasts';

export function KnownHostsPanel() {
  const { knownHosts, loadKnownHosts } = useProfiles();
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    loadKnownHosts().catch((e) => toast.error(describeError(e)));
  }, [loadKnownHosts]);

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
      <p className="text-xs text-muted">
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
        <Button icon={<Download size={14} />} busy={busy} onClick={() => void importFile()}>
          Импортировать
        </Button>
      </div>
      {knownHosts.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted">
          Доверенных ключей пока нет.
        </div>
      ) : (
        <table className="w-full border-separate border-spacing-0 text-[13px]">
          <thead className="text-left text-xs text-muted">
            <tr>
              <th className="border-b border-border py-1.5 font-medium">Хост</th>
              <th className="border-b border-border py-1.5 font-medium">Алгоритм</th>
              <th className="border-b border-border py-1.5 font-medium">Отпечаток SHA256</th>
              <th className="border-b border-border py-1.5 font-medium">Источник</th>
              <th className="border-b border-border py-1.5" />
            </tr>
          </thead>
          <tbody>
            {knownHosts.map((k) => (
              <tr key={k.id} className="hover:bg-surface">
                <td className="border-b border-border py-1.5 font-mono text-xs" data-selectable>
                  {k.host}
                  {k.port !== 22 && `:${k.port}`}
                </td>
                <td className="border-b border-border py-1.5 text-xs text-muted">{k.algorithm}</td>
                <td
                  className="max-w-80 truncate border-b border-border py-1.5 font-mono text-xs"
                  title={k.fingerprint}
                  data-selectable
                >
                  {k.fingerprint}
                </td>
                <td className="border-b border-border py-1.5 text-xs text-muted">
                  {k.source === 'imported' ? 'импорт' : 'подтверждён'}
                </td>
                <td className="border-b border-border py-1.5 text-right">
                  <IconButton
                    label={`Удалить ключ ${k.host}`}
                    icon={<Trash2 size={14} />}
                    className="hover:text-danger"
                    onClick={async () => {
                      try {
                        await api.knownHostDelete(k.id);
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
      )}
    </div>
  );
}
