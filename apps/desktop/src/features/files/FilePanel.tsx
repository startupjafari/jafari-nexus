import { useRef, useState } from 'react';
import {
  ArrowUp,
  File,
  FilePen,
  Folder,
  FolderPlus,
  Link2,
  RefreshCw,
  Shield,
  Trash2,
} from 'lucide-react';

import { Button, IconButton } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { parentPath, useFiles, type Side } from '../../stores/files';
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
  const [dialog, setDialog] = useState<'mkdir' | 'rename' | 'chmod' | 'delete' | null>(null);
  const [dropping, setDropping] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  const target = panel.selected.length ? panel.selected : panel.cursor ? [panel.cursor] : [];
  const current = panel.entries.find((e) => e.path === (panel.cursor ?? target[0]));
  const open = (path: string) => {
    const e = panel.entries.find((x) => x.path === path);
    if (e?.kind === 'dir') void store.navigate(side, e.path);
  };
  const canCopy = !disabled && !!useFiles.getState().browser && target.length > 0;

  const onKeyDown = (e: React.KeyboardEvent) => {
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
      Delete: () => target.length && setDialog('delete'),
      F8: () => target.length && setDialog('delete'),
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
      className={`flex min-h-0 min-w-0 flex-1 flex-col rounded-lg border bg-surface ${dropping ? 'border-accent' : 'border-border'}`}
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
      <header className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        <span className="px-1 text-xs font-semibold tracking-wide text-muted uppercase">
          {title}
        </span>
        <IconButton
          label="Вверх (Backspace)"
          icon={<ArrowUp size={14} />}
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
          <input
            aria-label={`Путь: ${title}`}
            disabled={disabled}
            value={pathDraft ?? panel.path}
            onChange={(e) => setPathDraft(e.target.value)}
            onBlur={() => setPathDraft(null)}
            className="h-7 w-full rounded border border-border bg-surface-2 px-2 font-mono text-xs text-fg focus:border-accent focus:outline-none"
          />
        </form>
        <IconButton
          label="Обновить"
          icon={<RefreshCw size={14} />}
          disabled={disabled}
          onClick={() => void store.refresh(side)}
        />
        <IconButton
          label="Новая папка (F7)"
          icon={<FolderPlus size={14} />}
          disabled={disabled}
          onClick={() => setDialog('mkdir')}
        />
        <IconButton
          label="Переименовать (F2)"
          icon={<FilePen size={14} />}
          disabled={disabled || !current}
          onClick={() => setDialog('rename')}
        />
        <IconButton
          label="Права"
          icon={<Shield size={14} />}
          disabled={disabled || !current || current.permissions == null}
          onClick={() => setDialog('chmod')}
        />
        <IconButton
          label="Удалить (Del)"
          icon={<Trash2 size={14} />}
          disabled={disabled || target.length === 0}
          className="hover:text-danger"
          onClick={() => setDialog('delete')}
        />
        <Button
          size="sm"
          variant="primary"
          disabled={!canCopy}
          onClick={() => void store.copy(side, target)}
        >
          {side === 'local' ? 'Загрузить →' : '← Скачать'} (F5)
        </Button>
      </header>
      <div
        ref={list}
        role="listbox"
        aria-label={`Файлы: ${title}`}
        aria-multiselectable
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-auto focus:outline-none"
      >
        {disabled ? (
          <p className="p-6 text-center text-muted">Откройте SFTP для подключённой SSH-сессии</p>
        ) : panel.error ? (
          <p role="alert" className="p-4 text-[13px] text-danger">
            {panel.error}
          </p>
        ) : panel.loading && panel.entries.length === 0 ? (
          <p className="p-4 text-muted">Загрузка…</p>
        ) : panel.entries.length === 0 ? (
          <p className="p-4 text-muted">Папка пуста</p>
        ) : (
          <table className="w-full text-[13px]">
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
                    className={`cursor-default ${selected ? 'bg-accent-soft' : 'hover:bg-surface-2'} ${cursor ? 'outline outline-1 -outline-offset-1 outline-accent/50' : ''}`}
                  >
                    <td className="w-6 py-1 pl-2">
                      {e.kind === 'dir' ? (
                        <Folder size={14} className="text-accent" />
                      ) : e.kind === 'symlink' ? (
                        <Link2 size={14} className="text-warning" />
                      ) : (
                        <File size={14} className="text-muted" />
                      )}
                    </td>
                    <td
                      className="max-w-0 truncate py-1 pr-2"
                      title={e.linkTarget ? `${e.name} → ${e.linkTarget}` : e.name}
                      data-selectable
                    >
                      {e.name}
                      {e.linkTarget && <span className="text-faint"> → {e.linkTarget}</span>}
                    </td>
                    <td className="w-20 py-1 pr-2 text-right text-xs text-muted">
                      {e.kind === 'file' ? formatSize(e.size) : ''}
                    </td>
                    <td className="w-32 py-1 pr-2 text-xs text-muted">{formatTime(e.modified)}</td>
                    <td className="w-24 py-1 pr-2 font-mono text-[11px] text-faint">
                      {formatMode(e.permissions)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <footer className="border-t border-border px-3 py-1 text-[11px] text-faint">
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
      <Dialog
        open={dialog === 'delete'}
        title="Удалить?"
        onClose={() => setDialog(null)}
        footer={
          <>
            <Button onClick={() => setDialog(null)}>Отмена</Button>
            <Button
              variant="danger"
              onClick={() => {
                setDialog(null);
                void store.remove(side, target);
              }}
            >
              Удалить
            </Button>
          </>
        }
      >
        <p className="text-[13px]">
          {target.length === 1 ? (
            <>
              <b>{target[0]}</b> будет удалён
              {panel.entries.find((x) => x.path === target[0])?.kind === 'dir'
                ? ' вместе со всем содержимым'
                : ''}
              .
            </>
          ) : (
            <>Будет удалено объектов: {target.length} (папки — со всем содержимым).</>
          )}{' '}
          Символьные ссылки удаляются сами, без цели.{' '}
          {side === 'remote' ? 'Действие на сервере необратимо.' : 'Файлы удаляются без корзины.'}
        </p>
      </Dialog>
    </section>
  );
}
