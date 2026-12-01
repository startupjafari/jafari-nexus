import { useEffect, useMemo, useState } from 'react';
import {
  Download,
  Folder,
  FolderOpen,
  Layers,
  Pencil,
  Play,
  Plus,
  Search,
  SearchX,
  Star,
  TextCursorInput,
  Trash2,
  Upload,
} from 'lucide-react';
import type { Snippet, SnippetInput } from '@jafari-nexus/shared-types';

import { Button, IconButton } from '../../components/Button';
import { Dialog, DialogActions } from '../../components/Dialog';
import { Field, TextInput } from '../../components/Field';
import { PageHeader } from '../../components/PageHeader';
import { cn } from '../../shared/lib/utils';
import { Badge } from '../../shared/ui/badge';
import { EmptyState } from '../../shared/ui/empty-state';
import { Textarea } from '../../shared/ui/textarea';
import { api } from '../../ipc/api';
import { openFile, saveFile } from '../../ipc/dialog';
import { describeError, toIpcError } from '../../ipc/errors';
import { useSnippets } from '../../stores/snippets';
import { toast } from '../../stores/toasts';
import { startSnippet } from './run';
import { matchesSnippet, parseVars } from './vars';
import { confirmDestructive } from '../../app/confirm';
import { contextMenuHandlers, type CtxItem } from '../../app/contextMenu';
import { chordLabel } from '../../app/shortcuts';
import { Checkbox } from '../../shared/ui/checkbox';
import { useCreateRequest } from '../../stores/ui';

const fail = (e: unknown) => toast.error(describeError(e));
const toInput = (s: Snippet): SnippetInput => ({
  name: s.name,
  description: s.description,
  command: s.command,
  category: s.category,
  tags: s.tags,
  favorite: s.favorite,
});

const setFavorite = (s: Snippet, favorite: boolean) =>
  api.snippetUpdate(s.id, { ...toInput(s), favorite }).catch(fail);

async function removeSnippet(s: Snippet) {
  const ok = await confirmDestructive({
    title: `Удалить сниппет «${s.name}»?`,
    message: 'Команда будет удалена из списка сниппетов.',
    action: 'Удалить',
  }).catch((e: unknown) => {
    fail(e);
    return false;
  });
  if (ok) await api.snippetDelete(s.id).catch(fail);
}

export function SnippetsView() {
  const pickerChord = chordLabel('snippetPicker');
  const { snippets, load } = useSnippets();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [onlyFav, setOnlyFav] = useState(false);
  const [editing, setEditing] = useState<Snippet | 'new' | null>(null);
  useCreateRequest('snippet', () => setEditing('new'));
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
  const rowMenu = (s: Snippet): CtxItem[] => [
    { label: 'Вставить в терминал', action: () => startSnippet(s, false) },
    { label: 'Выполнить', action: () => startSnippet(s, true) },
    'separator',
    { label: 'Изменить…', action: () => setEditing(s) },
    {
      label: s.favorite ? 'Убрать из избранного' : 'В избранное',
      action: () => setFavorite(s, !s.favorite),
    },
    'separator',
    { label: 'Удалить', action: () => removeSnippet(s) },
  ];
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
          className="flex w-56 shrink-0 flex-col gap-0.5 border-r border-border bg-sidebar p-3 text-sm"
        >
          <p className="px-3 pt-1 pb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground/70 uppercase">
            Подборки
          </p>
          <CatButton
            active={!category && !onlyFav}
            onClick={() => (setCategory(null), setOnlyFav(false))}
          >
            <Layers size={16} className="shrink-0" />
            <span className="flex-1 truncate">Все</span>
            <span className="text-xs tabular-nums opacity-70">{snippets.length}</span>
          </CatButton>
          <CatButton active={onlyFav} onClick={() => (setOnlyFav(true), setCategory(null))}>
            <Star size={16} className="shrink-0" />
            <span className="flex-1 truncate">Избранное</span>
          </CatButton>
          {categories.length > 0 && (
            <p className="px-3 pt-3 pb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground/70 uppercase">
              Категории
            </p>
          )}
          {categories.map((c) => (
            <CatButton
              key={c}
              active={category === c}
              onClick={() => (setCategory(c), setOnlyFav(false))}
            >
              <Folder size={16} className="shrink-0" />
              <span className="flex-1 truncate">{c}</span>
            </CatButton>
          ))}
        </aside>
        <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-auto px-6 py-5">
          <div className="relative w-full max-w-md">
            <Search
              size={16}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
            />
            <TextInput
              aria-label="Поиск сниппетов"
              placeholder="Поиск: имя, команда, #тег…"
              className="w-full pl-9"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {shown.length === 0 ? (
            snippets.length ? (
              <EmptyState
                icon={<SearchX size={22} />}
                title="Ничего не найдено"
                description="Попробуйте другое слово или #тег."
              />
            ) : (
              <EmptyState
                icon={<TextCursorInput size={22} />}
                title="Сниппетов пока нет"
                description={`Сохраняйте частые команды с переменными {{имя}} и вставляйте их в любой терминал${pickerChord ? ` — ${pickerChord}` : ''}.`}
                action={
                  <Button
                    variant="primary"
                    icon={<Plus size={14} />}
                    onClick={() => setEditing('new')}
                  >
                    Создать сниппет
                  </Button>
                }
              />
            )
          ) : (
            <ul className="flex max-w-4xl flex-col gap-2" aria-label="Сниппеты">
              {shown.map((s) => (
                <li
                  key={s.id}
                  aria-label={s.name}
                  className="group rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10 transition-shadow hover:ring-foreground/20"
                  {...contextMenuHandlers(() => rowMenu(s))}
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label={
                        s.favorite ? `Убрать «${s.name}» из избранного` : `В избранное «${s.name}»`
                      }
                      aria-pressed={s.favorite}
                      onClick={() => void setFavorite(s, !s.favorite)}
                      className="text-muted-foreground/70 hover:text-warning"
                    >
                      <Star size={14} className={s.favorite ? 'fill-warning text-warning' : ''} />
                    </button>
                    <p className="min-w-0 flex-1 truncate font-medium">
                      {s.name}
                      {s.category && (
                        <Badge variant="outline" className="ml-2 px-2 py-0 text-[10px] font-normal">
                          {s.category}
                        </Badge>
                      )}
                      {s.tags.map((t) => (
                        <Badge key={t} variant="secondary" className="ml-1.5 px-2 py-0 text-[10px]">
                          #{t}
                        </Badge>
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
                      className="hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => void removeSnippet(s)}
                    />
                  </div>
                  <pre className="mt-2 ml-6 truncate rounded-lg bg-muted px-2.5 py-1.5 font-mono text-xs text-foreground/80">
                    {s.command}
                  </pre>
                  {s.description && (
                    <p className="mt-1.5 pl-6 text-xs text-muted-foreground">{s.description}</p>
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
      className={cn(
        'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left font-medium transition-colors',
        active
          ? 'bg-primary/10 text-primary'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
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
          <Textarea
            id={id}
            rows={4}
            spellCheck={false}
            value={v.command}
            onChange={(e) => setV({ ...v, command: e.target.value })}
            className="font-mono text-[13px]"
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
        <Checkbox
          checked={v.favorite}
          onCheckedChange={(c) => setV({ ...v, favorite: c === true })}
        />
        В избранное
      </label>
      {error && !error.field && (
        <p role="alert" className="text-xs text-destructive">
          {error.text}
        </p>
      )}
      <DialogActions
        primary={{ label: initial ? 'Сохранить' : 'Создать', submit: true }}
        cancel={onDone}
      />
    </form>
  );
}

const SNIPPET_FILES = [{ name: 'Сниппеты Nexus (JSON)', extensions: ['json'] }];

function TransferForm({ mode, onDone }: { mode: 'import' | 'export'; onDone: () => void }) {
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    api.localHome().then(
      (home) => setPath((p) => p || `${home.replace(/[\\/]$/, '')}/nexus-snippets.json`),
      () => {},
    );
  }, []);

  // The native dialog only returns a path; the core reads or writes the file.
  async function browse() {
    setPicking(true);
    try {
      const opts = { defaultPath: path.trim(), filters: SNIPPET_FILES };
      const picked =
        mode === 'import'
          ? await openFile({ ...opts, title: 'Импорт сниппетов' })
          : await saveFile({ ...opts, title: 'Экспорт сниппетов' });
      if (picked) {
        setPath(picked);
        setError(null);
      }
    } catch (err) {
      setError(describeError(err));
    } finally {
      setPicking(false);
    }
  }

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
          <div className="flex gap-2">
            <TextInput
              id={id}
              className="min-w-0 flex-1 font-mono"
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            <Button
              icon={<FolderOpen size={14} />}
              busy={picking}
              title={mode === 'import' ? 'Выбрать файл для импорта' : 'Выбрать, куда сохранить'}
              onClick={() => void browse()}
            >
              Выбрать…
            </Button>
          </div>
        )}
      </Field>
      <DialogActions
        primary={{
          label: mode === 'import' ? 'Импортировать' : 'Экспортировать',
          submit: true,
          disabled: !path.trim(),
        }}
        cancel={onDone}
      />
    </form>
  );
}
