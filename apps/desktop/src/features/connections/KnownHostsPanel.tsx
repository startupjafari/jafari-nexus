import { useEffect, useState } from 'react';
import { Download, FolderOpen, ShieldCheck, Trash2 } from 'lucide-react';
import type { KnownHost } from '@jafari-nexus/shared-types';

import { confirmDestructive } from '../../app/confirm';
import type { CtxItem } from '../../app/contextMenu';
import { Button, IconButton } from '../../components/Button';
import { DataTable, type DataTableColumn } from '../../components/DataTable';
import { TextInput } from '../../components/Field';
import { api } from '../../ipc/api';
import { openFile } from '../../ipc/dialog';
import { describeError } from '../../ipc/errors';
import { useProfiles } from '../../stores/profiles';
import { toast } from '../../stores/toasts';
import { EmptyState } from '../../shared/ui/empty-state';
import { Badge } from '../../shared/ui/badge';

const hostId = (k: KnownHost) => k.id;
/** `host`, or `host:port` off the default port. */
const hostName = (k: KnownHost) => `${k.host}${k.port !== 22 ? `:${k.port}` : ''}`;
const BY_HOST = { column: 'host', direction: 'asc' } as const;

/** Removes trusted keys after one native confirmation; the list reloads on the core's event. */
async function removeKeys(keys: KnownHost[]) {
  if (keys.length === 0) return;
  try {
    const yes = await confirmDestructive({
      title:
        keys.length === 1
          ? `Удалить ключ ${hostName(keys[0]!)}?`
          : `Удалить ключи (${keys.length})?`,
      message:
        keys.length === 1
          ? 'При следующем подключении отпечаток сервера придётся сверить заново.'
          : 'При следующем подключении к этим серверам отпечатки придётся сверить заново.',
      action: 'Удалить',
    });
    if (!yes) return;
    for (const k of keys) await api.knownHostDelete(k.id);
  } catch (e) {
    toast.error(describeError(e));
  }
}

function copy(text: string) {
  navigator.clipboard
    .writeText(text)
    .then(() => toast.success('Скопировано'))
    .catch((e: unknown) => toast.error(describeError(e)));
}

const COLUMNS: DataTableColumn<KnownHost>[] = [
  {
    id: 'host',
    header: 'Хост',
    width: 200,
    minWidth: 80,
    grow: true,
    selectable: true,
    className: 'font-mono text-xs',
    sortValue: hostName,
    cell: hostName,
  },
  {
    id: 'algorithm',
    header: 'Алгоритм',
    width: 130,
    className: 'text-xs text-muted-foreground',
    sortValue: (k) => k.algorithm,
    cell: (k) => k.algorithm,
  },
  {
    id: 'fingerprint',
    header: 'Отпечаток SHA256',
    width: 320,
    selectable: true,
    className: 'font-mono text-xs',
    sortValue: (k) => k.fingerprint,
    cellTitle: (k) => k.fingerprint,
    cell: (k) => k.fingerprint,
  },
  {
    id: 'source',
    header: 'Источник',
    width: 110,
    sortValue: (k) => k.source,
    cell: (k) => (
      <Badge
        variant={k.source === 'imported' ? 'secondary' : 'success'}
        className="py-0 text-[11px]"
      >
        {k.source === 'imported' ? 'импорт' : 'подтверждён'}
      </Badge>
    ),
  },
  {
    id: 'actions',
    header: '',
    width: 40,
    align: 'end',
    resizable: false,
    cell: (k) => (
      <IconButton
        label={`Удалить ключ ${k.host}`}
        icon={<Trash2 size={13} />}
        // Delete and the row menu do the same; the grid stays one Tab stop.
        tabIndex={-1}
        className="size-5 rounded-md hover:bg-destructive/10 hover:text-destructive [&_svg]:size-3.5"
        onClick={() => void removeKeys([k])}
      />
    ),
  },
];

function keysMenu(keys: KnownHost[]): CtxItem[] {
  const one = keys.length === 1 ? keys[0] : undefined;
  return [
    one && { label: 'Копировать отпечаток', action: () => copy(one.fingerprint) },
    one && { label: 'Копировать хост', action: () => copy(hostName(one)) },
    'separator',
    keys.length > 0 && {
      label: keys.length > 1 ? `Удалить ключи (${keys.length})` : 'Удалить ключ',
      action: () => removeKeys(keys),
    },
  ];
}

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
    <div className="flex h-full min-h-0 max-w-5xl flex-col gap-4">
      <p className="shrink-0 text-xs text-muted-foreground">
        Ключи серверов, которым вы доверяете. Новый ключ никогда не принимается автоматически; при
        смене ключа подключение блокируется, пока старый ключ не удалён здесь.
      </p>
      <div className="flex shrink-0 items-center gap-2">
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
        <div className="flex min-h-0 flex-col overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
          <DataTable
            label="Доверенные ключи"
            tableId="known-hosts"
            rows={knownHosts}
            columns={COLUMNS}
            getRowId={hostId}
            defaultSort={BY_HOST}
            typeahead={hostName}
            onDelete={(keys) => void removeKeys(keys)}
            contextMenu={keysMenu}
          />
        </div>
      )}
    </div>
  );
}
