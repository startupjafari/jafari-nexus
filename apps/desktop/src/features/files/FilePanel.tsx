import { useMemo, useState } from 'react';
import type { FileEntry } from '@jafari-nexus/shared-types';
import {
  ArrowUp,
  CornerLeftUp,
  Download,
  File,
  FilePen,
  Folder,
  FolderOpen,
  FolderPlus,
  Link2,
  Loader2,
  Monitor,
  Plug,
  RefreshCw,
  Server,
  Shield,
  Trash2,
  Upload,
} from 'lucide-react';

import { confirmDestructive } from '../../app/confirm';
import type { CtxItem } from '../../app/contextMenu';
import { Button, IconButton } from '../../components/Button';
import {
  DataTable,
  type DataTableColumn,
  type DataTableRowProps,
} from '../../components/DataTable';
import { cn } from '../../shared/lib/utils';
import { Input } from '../../shared/ui/input';
import { describeError } from '../../ipc/errors';
import { parentPath, useFiles, type PanelState, type Side } from '../../stores/files';
import { toast } from '../../stores/toasts';
import { ChmodDialog, NameDialog } from './FileDialogs';
import { formatMode, formatSize, formatTime } from './format';

const DRAG_TYPE = 'application/x-nexus-files';

/** Id of the `..` row: never a real path on either side. */
const UP = '\u0000..';
const UP_ENTRY: FileEntry = {
  name: '..',
  path: UP,
  kind: 'dir',
  size: 0,
  modified: null,
  permissions: null,
  linkTarget: null,
};
const isUp = (e: FileEntry) => e.path === UP;
const pathOf = (e: FileEntry) => e.path;
/** `..` on top, then folders, then files — in either sort direction. */
const rank = (e: FileEntry) => (isUp(e) ? 0 : e.kind === 'dir' ? 1 : 2);
const nameOf = (e: FileEntry) => e.name;
const BY_NAME = { column: 'name', direction: 'asc' } as const;

/** What a command acts on: the selection, else the cursor row (never `..`). */
function targetOf(p: PanelState): string[] {
  const paths = p.selected.length ? p.selected : p.cursor ? [p.cursor] : [];
  return paths.filter((x) => x !== UP);
}

function EntryIcon({ entry }: { entry: FileEntry }) {
  if (isUp(entry)) return <CornerLeftUp size={14} className="shrink-0 text-muted-foreground" />;
  if (entry.kind === 'dir')
    return <Folder size={15} className="shrink-0 fill-primary/15 text-primary" />;
  if (entry.kind === 'symlink') return <Link2 size={14} className="shrink-0 text-warning" />;
  return <File size={14} className="shrink-0 text-muted-foreground" />;
}

const COLUMNS: DataTableColumn<FileEntry>[] = [
  {
    id: 'name',
    header: 'Имя',
    width: 200,
    minWidth: 100,
    grow: true,
    selectable: true,
    sortValue: nameOf,
    cellTitle: (e) =>
      isUp(e) ? 'На уровень вверх' : e.linkTarget ? `${e.name} → ${e.linkTarget}` : e.name,
    cell: (e) => (
      <span className="flex min-w-0 items-center gap-2">
        <EntryIcon entry={e} />
        <span className="truncate">
          {e.name}
          {e.linkTarget && <span className="text-muted-foreground/70"> → {e.linkTarget}</span>}
        </span>
      </span>
    ),
  },
  {
    id: 'size',
    header: 'Размер',
    width: 84,
    align: 'end',
    descFirst: true,
    className: 'text-xs text-muted-foreground tabular-nums',
    sortValue: (e) => (e.kind === 'file' ? e.size : null),
    cell: (e) => (e.kind === 'file' ? formatSize(e.size) : ''),
  },
  {
    id: 'modified',
    header: 'Изменён',
    width: 128,
    descFirst: true,
    className: 'text-xs text-muted-foreground tabular-nums',
    sortValue: (e) => e.modified,
    cell: (e) => formatTime(e.modified),
  },
  {
    id: 'perms',
    header: 'Права',
    width: 84,
    optional: true,
    className: 'font-mono text-[11px] text-muted-foreground/70',
    sortValue: (e) => e.permissions,
    cell: (e) => formatMode(e.permissions),
  },
];

/** One side of the two-panel manager. */
export function FilePanel({
  side,
  title,
  disabled,
}: {
  side: Side;
  title: string;
  disabled?: boolean;
}) {
  const panel = useFiles((s) => s[side]);
  const store = useFiles();
  const other: Side = side === 'local' ? 'remote' : 'local';
  const [pathDraft, setPathDraft] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'mkdir' | 'rename' | 'chmod' | null>(null);
  const [dropping, setDropping] = useState(false);

  const target = targetOf(panel);
  const current = panel.entries.find((e) => e.path === (panel.cursor ?? target[0]));
  const canCopy = !disabled && !!store.browser && target.length > 0;

  /** Selection and cursor straight into the store (the table keeps the order). */
  const setPanel = (patch: Partial<PanelState>) =>
    useFiles.setState((s) =>
      side === 'local'
        ? { local: { ...s.local, ...patch } }
        : { remote: { ...s.remote, ...patch } },
    );

  const goUp = async () => {
    const from = useFiles.getState()[side].path;
    const to = parentPath(side, from);
    if (!from || to === from) return;
    await store.navigate(side, to);
    // Land on the folder we came from, as file managers do.
    if (useFiles.getState()[side].entries.some((e) => e.path === from)) setPanel({ cursor: from });
  };

  const openPath = (path: string | null) => {
    if (path === UP) return void goUp();
    const e = useFiles.getState()[side].entries.find((x) => x.path === path);
    if (e?.kind === 'dir') void store.navigate(side, e.path);
  };

  // `..` heads a listing that has a parent; an empty folder shows its hint instead.
  const hasParent = !!panel.path && parentPath(side, panel.path) !== panel.path;
  const hidden = !!disabled || !!panel.error;
  const rows = useMemo(() => {
    if (hidden) return [];
    return panel.entries.length > 0 && hasParent ? [UP_ENTRY, ...panel.entries] : panel.entries;
  }, [hidden, panel.entries, hasParent]);

  const removeEntries = async (paths: string[]) => {
    if (paths.length === 0) return;
    const first = useFiles.getState()[side].entries.find((x) => x.path === paths[0]);
    const what =
      paths.length > 1
        ? 'Папки удаляются со всем содержимым, символьные ссылки — без цели.'
        : first?.kind === 'dir'
          ? 'Папка удаляется вместе со всем содержимым.'
          : first?.kind === 'symlink'
            ? 'Удаляется только ссылка, не её цель.'
            : '';
    const ok = await confirmDestructive({
      title:
        paths.length > 1
          ? `Удалить объекты (${paths.length})?`
          : `Удалить «${first?.name ?? paths[0]}»?`,
      message: [
        paths.length === 1 ? paths[0] : '',
        what,
        side === 'remote' ? 'Действие на сервере необратимо.' : 'Файлы удаляются без корзины.',
      ]
        .filter(Boolean)
        .join('\n'),
      action: 'Удалить',
    }).catch((e: unknown) => {
      toast.error(describeError(e));
      return false;
    });
    if (ok) await store.remove(side, paths);
  };

  /** The menu for the selection (or the row under the cursor), built when it opens. */
  const selectionMenu = (): CtxItem[] => {
    const state = useFiles.getState();
    const p = state[side];
    const paths = targetOf(p);
    const one = paths.length === 1 ? p.entries.find((x) => x.path === paths[0]) : undefined;
    // Rename and chmod act on the cursor row.
    const onOne = (d: 'rename' | 'chmod') => () => {
      if (one) state.setCursor(side, one.path);
      setDialog(d);
    };
    return [
      one?.kind === 'dir' && { label: 'Открыть', action: () => state.navigate(side, one.path) },
      !!state.browser &&
        paths.length > 0 && {
          label: side === 'local' ? 'Загрузить на сервер' : 'Скачать на компьютер',
          action: () => state.copy(side, paths),
        },
      'separator',
      one && { label: 'Переименовать…', action: onOne('rename') },
      { label: 'Новая папка…', action: () => setDialog('mkdir') },
      one?.permissions != null && { label: 'Права…', action: onOne('chmod') },
      'separator',
      paths.length > 0 && { label: 'Удалить', action: () => removeEntries(paths) },
    ];
  };

  /** The menu for the folder itself (a click on empty space). */
  const folderMenu = (): CtxItem[] => [
    { label: 'Новая папка…', action: () => setDialog('mkdir') },
    { label: 'Обновить', action: () => store.refresh(side) },
  ];

  /**
   * Norton keys on top of the table's own (arrows, Shift ranges, Ctrl+A,
   * Enter, Delete, Shift+F10): F5 copy to the other side, F7 new folder,
   * F2 rename, F8 delete, Backspace up a level.
   */
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled || e.ctrlKey || e.altKey || e.metaKey) return;
    const paths = targetOf(useFiles.getState()[side]);
    const keys: Record<string, () => void> = {
      Backspace: () => void goUp(),
      F5: () => canCopy && void store.copy(side, paths),
      F7: () => setDialog('mkdir'),
      F2: () => current && setDialog('rename'),
      F8: () => void removeEntries(paths),
    };
    const f = keys[e.key];
    if (f) {
      e.preventDefault();
      f();
    }
  };

  const rowProps = (e: FileEntry): DataTableRowProps =>
    isUp(e)
      ? {}
      : {
          'data-path': e.path,
          draggable: true,
          onDragStart: (ev) => {
            const sel = useFiles.getState()[side].selected;
            const paths = sel.includes(e.path) ? sel : [e.path];
            ev.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ from: side, paths }));
            ev.dataTransfer.effectAllowed = 'copy';
          },
        };

  return (
    <section
      aria-label={title}
      data-panel={side}
      className={cn(
        'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-card ring-1 transition-shadow',
        dropping ? 'ring-2 ring-primary' : 'ring-foreground/10',
      )}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(DRAG_TYPE)) {
          e.preventDefault();
          setDropping(true);
        }
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(e) => {
        setDropping(false);
        const raw = e.dataTransfer.getData(DRAG_TYPE);
        if (!raw) return;
        e.preventDefault();
        const { from, paths } = JSON.parse(raw) as { from: Side; paths: string[] };
        if (from !== side) void store.copy(from, paths);
      }}
    >
      <header className="flex flex-col gap-2 border-b border-border px-3 py-2.5">
        <div className="flex items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            {side === 'local' ? <Monitor size={15} /> : <Server size={15} />}
          </span>
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
          <Button
            size="sm"
            variant="primary"
            disabled={!canCopy}
            icon={side === 'local' ? <Upload size={14} /> : <Download size={14} />}
            onClick={() => void store.copy(side, target)}
          >
            {side === 'local' ? 'Загрузить' : 'Скачать'}
            <kbd className="ml-0.5 rounded-lg bg-primary-foreground/15 px-1 text-[10px] font-medium">
              F5
            </kbd>
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <IconButton
            label="Вверх (Backspace)"
            icon={<ArrowUp size={15} />}
            disabled={disabled}
            onClick={() => void goUp()}
          />
          <form
            className="min-w-0 flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              if (pathDraft !== null) void store.navigate(side, pathDraft.trim());
              setPathDraft(null);
            }}
          >
            <Input
              size="sm"
              aria-label={`Путь: ${title}`}
              disabled={disabled}
              value={pathDraft ?? panel.path}
              onChange={(e) => setPathDraft(e.target.value)}
              onBlur={() => setPathDraft(null)}
              className="rounded-lg font-mono text-xs"
            />
          </form>
          <IconButton
            label="Обновить"
            icon={<RefreshCw size={15} />}
            disabled={disabled}
            onClick={() => void store.refresh(side)}
          />
          <span className="mx-0.5 h-5 w-px bg-border" aria-hidden />
          <IconButton
            label="Новая папка (F7)"
            icon={<FolderPlus size={15} />}
            disabled={disabled}
            onClick={() => setDialog('mkdir')}
          />
          <IconButton
            label="Переименовать (F2)"
            icon={<FilePen size={15} />}
            disabled={disabled || !current}
            onClick={() => setDialog('rename')}
          />
          <IconButton
            label="Права"
            icon={<Shield size={15} />}
            disabled={disabled || !current || current.permissions == null}
            onClick={() => setDialog('chmod')}
          />
          <IconButton
            label="Удалить (Del)"
            icon={<Trash2 size={15} />}
            disabled={disabled || target.length === 0}
            className="hover:bg-destructive/10 hover:text-destructive"
            onClick={() => void removeEntries(target)}
          />
        </div>
      </header>
      <DataTable
        label={`Файлы: ${title}`}
        tableId={`files-${side}`}
        className="flex-1"
        rows={rows}
        columns={COLUMNS}
        getRowId={pathOf}
        defaultSort={BY_NAME}
        sortGroup={rank}
        typeahead={nameOf}
        selected={panel.selected}
        focused={panel.cursor}
        onSelectionChange={(selected, cursor) =>
          setPanel({ selected: selected.filter((x) => x !== UP), cursor })
        }
        onActivate={(rs) =>
          openPath(rs.length === 1 ? rs[0]!.path : useFiles.getState()[side].cursor)
        }
        onDelete={(rs) => void removeEntries(rs.map(pathOf).filter((x) => x !== UP))}
        onKeyDown={onKeyDown}
        contextMenu={
          disabled
            ? undefined
            : (rs) => (rs.length === 0 || rs.every(isUp) ? folderMenu() : selectionMenu())
        }
        rowProps={rowProps}
        empty={
          disabled ? (
            <PanelState
              icon={<Plug size={20} />}
              title="Сервер не открыт"
              text="Выберите подключённую SSH-сессию вверху — SFTP откроется без повторного входа."
            />
          ) : panel.error ? (
            <div
              role="alert"
              className="m-3 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              {panel.error}
            </div>
          ) : panel.loading ? (
            <PanelState icon={<Loader2 size={20} className="animate-spin" />} title="Загрузка…" />
          ) : (
            <PanelState
              icon={<FolderOpen size={20} />}
              title="Папка пуста"
              text={`Перетащите сюда файлы из соседней панели или создайте папку (F7).${hasParent ? ' Backspace — на уровень вверх.' : ''}`}
            />
          )
        }
      />
      <footer className="border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
        {panel.entries.length} объектов
        {panel.selected.length > 1 ? ` · выбрано ${panel.selected.length}` : ''} ·{' '}
        {other === 'remote' ? 'F5 — на сервер' : 'F5 — на компьютер'}
      </footer>

      <NameDialog
        open={dialog === 'mkdir'}
        title="Новая папка"
        submit="Создать"
        onClose={() => setDialog(null)}
        onSubmit={(n) => {
          setDialog(null);
          void store.mkdir(side, n);
        }}
      />
      <NameDialog
        open={dialog === 'rename' && !!current}
        title="Переименовать"
        initial={current?.name}
        submit="Переименовать"
        onClose={() => setDialog(null)}
        onSubmit={(n) => {
          setDialog(null);
          if (current) void store.rename(side, current.path, n);
        }}
      />
      <ChmodDialog
        open={dialog === 'chmod' && !!current}
        name={current?.name ?? ''}
        mode={current?.permissions ?? 0o644}
        onClose={() => setDialog(null)}
        onSubmit={(m) => {
          setDialog(null);
          if (current) void store.chmod(side, current.path, m);
        }}
      />
    </section>
  );
}

function PanelState({
  icon,
  title,
  text,
}: {
  icon: React.ReactNode;
  title: string;
  text?: string;
}) {
  return (
    <div className="flex h-full min-h-48 flex-col items-center justify-center gap-3 p-8 text-center">
      <span className="flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
        {icon}
      </span>
      <div className="flex flex-col gap-1">
        <p className="text-sm font-semibold">{title}</p>
        {text && <p className="max-w-xs text-xs text-muted-foreground">{text}</p>}
      </div>
    </div>
  );
}
