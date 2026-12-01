import { useEffect, useMemo, useState } from 'react';
import { Download, Pencil, Play, Plus, Star, TextCursorInput, Trash2, Upload } from 'lucide-react';
import type { Snippet, SnippetInput } from '@jafari-nexus/shared-types';

import { Button, IconButton } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { Field, TextInput } from '../../components/Field';
import { PageHeader } from '../../components/PageHeader';
import { api } from '../../ipc/api';
import { describeError, toIpcError } from '../../ipc/errors';
import { useSnippets } from '../../stores/snippets';
import { toast } from '../../stores/toasts';
import { startSnippet } from './run';
import { matchesSnippet, parseVars } from './vars';

const fail = (e: unknown) => toast.error(describeError(e));
const toInput = (s: Snippet): SnippetInput => ({
  name: s.name,
  description: s.description,
  command: s.command,
  category: s.category,
  tags: s.tags,
  favorite: s.favorite,
});

export function SnippetsView() {
  const { snippets, load } = useSnippets();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [onlyFav, setOnlyFav] = useState(false);
  const [editing, setEditing] = useState<Snippet | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Snippet | null>(null);
  const [transfer, setTransfer] = useState<'import' | 'export' | null>(null);

  useEffect(() => {
    load().catch(fail);
  }, [load]);

  const categories = useMemo(
    () =>
      [...new Set(snippets.map((s) => s.category).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [snippets],
  );
  const shown = snippets.filter(
    (s) =>
      (!category || s.category === category) &&
      (!onlyFav || s.favorite) &&
      matchesSnippet(s, query),
  );

  return (
    <>
      <PageHeader
        title="Сниппеты"
        subtitle="Команды с переменными {{имя}} или {{имя:значение}}"
        actions={
          <>
            <Button icon={<Upload size={14} />} onClick={() => setTransfer('import')}>
              Импорт
            </Button>
            <Button
              icon={<Download size={14} />}
              disabled={!snippets.length}
              onClick={() => setTransfer('export')}
            >
              Экспорт
            </Button>
            <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditing('new')}>
              Сниппет
            </Button>
          </>
        }
      />
      <div className="flex min-h-0 flex-1">
        <aside
          aria-label="Категории"
          className="w-48 shrink-0 border-r border-border p-3 text-[13px]"
        >
          <CatButton
            active={!category && !onlyFav}
            onClick={() => (setCategory(null), setOnlyFav(false))}
          >
            Все <span className="text-faint">{snippets.length}</span>
          </CatButton>
          <CatButton active={onlyFav} onClick={() => (setOnlyFav(true), setCategory(null))}>
            <Star size={12} className="text-warning" /> Избранное
          </CatButton>
          {categories.map((c) => (
            <CatButton
              key={c}
              active={category === c}
              onClick={() => (setCategory(c), setOnlyFav(false))}
            >
              {c}
            </CatButton>
          ))}
        </aside>
        <div className="min-w-0 flex-1 overflow-auto px-6 py-4">
          <TextInput
            aria-label="Поиск сниппетов"
            placeholder="Поиск: имя, команда, #тег…"
            className="mb-3 w-full max-w-md"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {shown.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted">
              {snippets.length
                ? 'Ничего не найдено.'
                : 'Сниппетов пока нет. Ctrl+Shift+L вставляет сниппет в терминал.'}
            </div>
          ) : (
            <ul className="flex max-w-4xl flex-col gap-1.5" aria-label="Сниппеты">
              {shown.map((s) => (
                <li
                  key={s.id}
                  aria-label={s.name}
                  className="group rounded-lg border border-border bg-surface px-3 py-2"
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label={
                        s.favorite ? `Убрать «${s.name}» из избранного` : `В избранное «${s.name}»`
                      }
                      aria-pressed={s.favorite}
                      onClick={() =>
                        void api
                          .snippetUpdate(s.id, { ...toInput(s), favorite: !s.favorite })
                          .catch(fail)
                      }
                      className="text-faint hover:text-warning"
                    >
                      <Star size={14} className={s.favorite ? 'fill-warning text-warning' : ''} />
                    </button>
                    <p className="min-w-0 flex-1 truncate font-medium">
                      {s.name}
                      {s.category && (
                        <span className="ml-2 text-xs font-normal text-muted">{s.category}</span>
                      )}
                      {s.tags.map((t) => (
                        <span
                          key={t}
                          className="ml-1.5 rounded bg-surface-3 px-1 text-[10px] font-normal text-muted"
                        >
                          #{t}
                        </span>
                      ))}
                    </p>
                    <Button
                      size="sm"
                      icon={<TextCursorInput size={11} />}
                      onClick={() => startSnippet(s, false)}
                    >
                      Вставить
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Play size={11} />}
                      onClick={() => startSnippet(s, true)}
                    >
                      Выполнить
                    </Button>
                    <IconButton
                      label={`Изменить ${s.name}`}
                      icon={<Pencil size={14} />}
                      onClick={() => setEditing(s)}
                    />
                    <IconButton
                      label={`Удалить ${s.name}`}
                      icon={<Trash2 size={14} />}
                      className="hover:text-danger"
                      onClick={() => setDeleting(s)}
                    />
                  </div>
                  <pre className="mt-1 truncate pl-6 font-mono text-xs text-muted">{s.command}</pre>
                  {s.description && (
                    <p className="mt-0.5 pl-6 text-xs text-faint">{s.description}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <Dialog
        open={editing !== null}
        title={editing === 'new' ? 'Новый сниппет' : `Сниппет «${editing?.name ?? ''}»`}
        onClose={() => setEditing(null)}
        width={600}
      >
        {editing !== null && (
          <SnippetForm
            key={editing === 'new' ? 'new' : editing.id}
            initial={editing === 'new' ? null : editing}
            categories={categories}
            onDone={() => setEditing(null)}
          />
        )}
      </Dialog>
      <Dialog
        open={deleting !== null}
        title="Удалить сниппет?"
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>Отмена</Button>
            <Button
              variant="danger"
              onClick={async () => {
                if (deleting) await api.snippetDelete(deleting.id).catch(fail);
                setDeleting(null);
              }}
            >
              Удалить
            </Button>
          </>
        }
      >
        <p className="text-[13px]">Сниппет «{deleting?.name}» будет удалён.</p>
      </Dialog>
      <Dialog
        open={transfer !== null}
        title={transfer === 'import' ? 'Импорт сниппетов' : 'Экспорт сниппетов'}
        onClose={() => setTransfer(null)}
      >
        {transfer && <TransferForm mode={transfer} onDone={() => setTransfer(null)} />}
      </Dialog>
    </>
  );
}

function CatButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`mb-0.5 flex w-full items-center gap-1.5 truncate rounded px-2 py-1 text-left ${
        active ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-fg'
      }`}
    >
      {children}
    </button>
  );
}

function SnippetForm({
  initial,
  categories,
  onDone,
}: {
  initial: Snippet | null;
  categories: string[];
  onDone: () => void;
}) {
  const [v, setV] = useState<SnippetInput>(
    initial
      ? toInput(initial)
      : { name: '', description: '', command: '', category: '', tags: [], favorite: false },
  );
  const [tags, setTags] = useState(v.tags.join(' '));
  const [error, setError] = useState<{ field?: string; text: string } | null>(null);
  const vars = parseVars(v.command);
  const fe = (f: string) => (error?.field === f ? error.text : null);
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const input = { ...v, tags: tags.split(/[\s,]+/).filter(Boolean) };
        try {
          if (initial) await api.snippetUpdate(initial.id, input);
          else await api.snippetCreate(input);
          onDone();
        } catch (err) {
          const ipc = toIpcError(err);
          setError({
            field: typeof ipc.details?.field === 'string' ? ipc.details.field : undefined,
            text: describeError(err),
          });
        }
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Название" error={fe('name')}>
          {(id) => (
            <TextInput
              id={id}
              value={v.name}
              onChange={(e) => setV({ ...v, name: e.target.value })}
            />
          )}
        </Field>
        <Field label="Категория" error={fe('category')}>
          {(id) => (
            <>
              <TextInput
                id={id}
                list={`${id}-cats`}
                value={v.category}
                onChange={(e) => setV({ ...v, category: e.target.value })}
              />
              <datalist id={`${id}-cats`}>
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </>
          )}
        </Field>
      </div>
      <Field
        label="Команда"
        error={fe('command')}
        hint={
          vars.length
            ? `Переменные: ${vars.map((x) => x.name).join(', ')}`
            : 'Переменные: {{имя}} или {{имя:по умолчанию}}'
        }
      >
        {(id) => (
          <textarea
            id={id}
            rows={4}
            spellCheck={false}
            value={v.command}
            onChange={(e) => setV({ ...v, command: e.target.value })}
            className="rounded border border-border bg-surface-2 p-2 font-mono text-[13px] text-fg focus:border-accent focus:outline-none"
          />
        )}
      </Field>
      <Field label="Описание" error={fe('description')}>
        {(id) => (
          <TextInput
            id={id}
            value={v.description}
            onChange={(e) => setV({ ...v, description: e.target.value })}
          />
        )}
      </Field>
      <Field label="Теги (через пробел)" error={fe('tags')}>
        {(id) => <TextInput id={id} value={tags} onChange={(e) => setTags(e.target.value)} />}
      </Field>
      <label className="flex items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          checked={v.favorite}
          onChange={(e) => setV({ ...v, favorite: e.target.checked })}
          className="accent-[var(--nx-accent)]"
        />
        В избранное
      </label>
      {error && !error.field && (
        <p role="alert" className="text-xs text-danger">
          {error.text}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button onClick={onDone}>Отмена</Button>
        <Button type="submit" variant="primary">
          {initial ? 'Сохранить' : 'Создать'}
        </Button>
      </div>
    </form>
  );
}

function TransferForm({ mode, onDone }: { mode: 'import' | 'export'; onDone: () => void }) {
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.localHome().then(
      (home) => setPath((p) => p || `${home.replace(/[\\/]$/, '')}/nexus-snippets.json`),
      () => {},
    );
  }, []);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        try {
          const n =
            mode === 'import'
              ? await api.snippetsImport(path.trim())
              : await api.snippetsExport(path.trim());
          toast.info(
            mode === 'import' ? `Импортировано сниппетов: ${n}` : `Экспортировано сниппетов: ${n}`,
          );
          onDone();
        } catch (err) {
          setError(describeError(err));
        }
      }}
    >
      <Field
        label="Файл (полный путь)"
        error={error}
        hint={
          mode === 'export'
            ? 'JSON; существующий файл не перезаписывается'
            : 'JSON, созданный экспортом Nexus; все записи проверяются, при ошибке не добавляется ничего'
        }
      >
        {(id) => (
          <TextInput
            id={id}
            className="w-full font-mono"
            value={path}
            onChange={(e) => setPath(e.target.value)}
          />
        )}
      </Field>
      <div className="flex justify-end gap-2">
        <Button onClick={onDone}>Отмена</Button>
        <Button type="submit" variant="primary" disabled={!path.trim()}>
          {mode === 'import' ? 'Импортировать' : 'Экспортировать'}
        </Button>
      </div>
    </form>
  );
}
