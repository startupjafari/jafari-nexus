import { useRef, useState } from 'react';
import {
  ArrowUp,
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
import {
  belowElement,
  openContextMenuFromKey,
  openContextMenuFromPointer,
  type CtxItem,
} from '../../app/contextMenu';
import { Button, IconButton } from '../../components/Button';
import { cn } from '../../shared/lib/utils';
import { Input } from '../../shared/ui/input';
import { describeError } from '../../ipc/errors';
import { parentPath, useFiles, type Side } from '../../stores/files';
import { toast } from '../../stores/toasts';
import { ChmodDialog, NameDialog } from './FileDialogs';
import { formatMode, formatSize, formatTime } from './format';

const DRAG_TYPE = 'application/x-nexus-files';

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
  const list = useRef<HTMLDivElement>(null);

  const target = panel.selected.length ? panel.selected : panel.cursor ? [panel.cursor] : [];
  const current = panel.entries.find((e) => e.path === (panel.cursor ?? target[0]));
  const open = (path: string) => {
    const e = panel.entries.find((x) => x.path === path);
    if (e?.kind === 'dir') void store.navigate(side, e.path);
  };
  const canCopy = !disabled && !!useFiles.getState().browser && target.length > 0;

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
    const paths = p.selected.length ? p.selected : p.cursor ? [p.cursor] : [];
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

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    const row = () =>
      panel.cursor
        ? list.current?.querySelector(`[data-path="${CSS.escape(panel.cursor)}"]`)
        : null;
    const anchor = () => belowElement(row() ?? e.currentTarget);
    if (openContextMenuFromKey(e, selectionMenu, anchor)) return;
    const ids = panel.entries.map((x) => x.path);
    const i = panel.cursor ? ids.indexOf(panel.cursor) : -1;
    const move = (j: number) => {
      const p = ids[Math.max(0, Math.min(ids.length - 1, j))];
      if (p) store.select(side, p, e.shiftKey ? 'range' : 'single');
      list.current
        ?.querySelector(`[data-path="${CSS.escape(p ?? '')}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    };
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(i + 1),
      ArrowUp: () => move(i - 1),
      Home: () => move(0),
      End: () => move(ids.length - 1),
      Enter: () => panel.cursor && open(panel.cursor),
      Backspace: () => void store.navigate(side, parentPath(side, panel.path)),
      F5: () => canCopy && void store.copy(side, target),
      F7: () => setDialog('mkdir'),
      F2: () => current && setDialog('rename'),
      Delete: () => void removeEntries(target),
      F8: () => void removeEntries(target),
    };
    const f = keys[e.key];
    if (f && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      f();
    }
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
            onClick={() => void store.navigate(side, parentPath(side, panel.path))}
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
      <div
        ref={list}
        role="listbox"
        aria-label={`Файлы: ${title}`}
        aria-multiselectable
        tabIndex={0}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => !disabled && openContextMenuFromPointer(e, folderMenu)}
        className="min-h-0 flex-1 overflow-auto focus:outline-none"
      >
        {disabled ? (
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
        ) : panel.loading && panel.entries.length === 0 ? (
          <PanelState icon={<Loader2 size={20} className="animate-spin" />} title="Загрузка…" />
        ) : panel.entries.length === 0 ? (
          <PanelState
            icon={<FolderOpen size={20} />}
            title="Папка пуста"
            text="Перетащите сюда файлы из соседней панели или создайте папку (F7)."
          />
        ) : (
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 z-10 bg-card/95 text-left text-[11px] font-medium text-muted-foreground backdrop-blur">
              <tr className="border-b border-border">
                <th className="w-8 py-1.5 pl-3 font-medium" aria-hidden />
                <th className="py-1.5 pr-2 font-medium">Имя</th>
                <th className="w-20 py-1.5 pr-2 text-right font-medium">Размер</th>
                <th className="w-32 py-1.5 pr-2 font-medium">Изменён</th>
                <th className="w-24 py-1.5 pr-3 font-medium">Права</th>
              </tr>
            </thead>
            <tbody>
              {panel.entries.map((e) => {
                const selected = panel.selected.includes(e.path);
                const cursor = panel.cursor === e.path;
                return (
                  <tr
                    key={e.path}
                    role="option"
                    aria-selected={selected}
                    data-path={e.path}
                    draggable
                    onDragStart={(ev) => {
                      const paths = selected ? panel.selected : [e.path];
                      ev.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ from: side, paths }));
                      ev.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={(ev) =>
                      store.select(
                        side,
                        e.path,
                        ev.shiftKey ? 'range' : ev.ctrlKey || ev.metaKey ? 'toggle' : 'single',
                      )
                    }
                    onDoubleClick={() => open(e.path)}
                    onContextMenu={(ev) => {
                      // A row outside the selection becomes the selection (as in file managers).
                      if (!useFiles.getState()[side].selected.includes(e.path))
                        store.select(side, e.path, 'single');
                      openContextMenuFromPointer(ev, selectionMenu);
                    }}
                    className={cn(
                      'h-8 cursor-default transition-colors',
                      selected ? 'bg-primary/10' : 'hover:bg-muted/70',
                      cursor && 'outline outline-1 -outline-offset-1 outline-primary/60',
                    )}
                  >
                    <td className="w-8 py-1 pl-3">
                      {e.kind === 'dir' ? (
                        <Folder size={15} className="fill-primary/15 text-primary" />
                      ) : e.kind === 'symlink' ? (
                        <Link2 size={14} className="text-warning" />
                      ) : (
                        <File size={14} className="text-muted-foreground" />
                      )}
                    </td>
                    <td
                      className="max-w-0 truncate py-1 pr-2"
                      title={e.linkTarget ? `${e.name} → ${e.linkTarget}` : e.name}
                      data-selectable
                    >
                      {e.name}
                      {e.linkTarget && (
                        <span className="text-muted-foreground/70"> → {e.linkTarget}</span>
                      )}
                    </td>
                    <td className="w-20 py-1 pr-2 text-right text-xs text-muted-foreground">
                      {e.kind === 'file' ? formatSize(e.size) : ''}
                    </td>
                    <td className="w-32 py-1 pr-2 text-xs text-muted-foreground">
                      {formatTime(e.modified)}
                    </td>
                    <td className="w-24 py-1 pr-3 font-mono text-[11px] text-muted-foreground/70">
                      {formatMode(e.permissions)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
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
