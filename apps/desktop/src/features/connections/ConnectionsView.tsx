import { useState } from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import type { ConnectionGroup } from '@jafari-nexus/shared-types';

import { Button, IconButton } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { GroupIcon } from '../../components/GroupIcon';
import { PageHeader } from '../../components/PageHeader';
import { describeError } from '../../ipc/errors';
import { useGroups } from '../../stores/groups';
import { toast } from '../../stores/toasts';
import { GroupDialog } from './GroupDialog';

export function ConnectionsView() {
  const { groups, loaded, create, update, remove, move } = useGroups();
  const [editing, setEditing] = useState<ConnectionGroup | null | 'new'>(null);
  const [deleting, setDeleting] = useState<ConnectionGroup | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>) {
    try {
      await action();
    } catch (e) {
      toast.error(describeError(e));
    }
  }

  return (
    <>
      <PageHeader
        title="Подключения"
        subtitle="Группы серверов: цвет, значок и порядок"
        actions={
          <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditing('new')}>
            Группа
          </Button>
        }
      />
      <div className="flex-1 overflow-auto px-6 py-5">
        {!loaded ? (
          <p className="text-muted">Загрузка…</p>
        ) : groups.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted">
            Групп пока нет. Создайте первую, чтобы упорядочить серверы.
          </div>
        ) : (
          <ul aria-label="Группы подключений" className="flex max-w-3xl flex-col gap-1.5">
            {groups.map((g, i) => (
              <li
                key={g.id}
                className="group flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 hover:border-border-strong"
              >
                <span
                  className="flex size-8 items-center justify-center rounded-md"
                  style={{ background: `${g.color}22` }}
                >
                  <GroupIcon icon={g.icon} color={g.color} size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{g.name}</p>
                  {g.description && <p className="truncate text-xs text-muted">{g.description}</p>}
                </div>
                <div className="flex items-center gap-0.5 opacity-60 group-hover:opacity-100">
                  <IconButton
                    label={`Поднять «${g.name}»`}
                    icon={<ArrowUp size={14} />}
                    disabled={i === 0}
                    onClick={() => run(() => move(g.id, -1))}
                  />
                  <IconButton
                    label={`Опустить «${g.name}»`}
                    icon={<ArrowDown size={14} />}
                    disabled={i === groups.length - 1}
                    onClick={() => run(() => move(g.id, 1))}
                  />
                  <IconButton
                    label={`Изменить «${g.name}»`}
                    icon={<Pencil size={14} />}
                    onClick={() => setEditing(g)}
                  />
                  <IconButton
                    label={`Удалить «${g.name}»`}
                    icon={<Trash2 size={14} />}
                    className="hover:text-danger"
                    onClick={() => setDeleting(g)}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <GroupDialog
        open={editing !== null}
        initial={editing === 'new' ? null : editing}
        onClose={() => setEditing(null)}
        onSubmit={async (input) => {
          if (editing && editing !== 'new') {
            await update(editing.id, input);
            toast.success(`Группа «${input.name.trim()}» сохранена`);
          } else {
            await create(input);
            toast.success(`Группа «${input.name.trim()}» создана`);
          }
        }}
      />

      <Dialog
        open={deleting !== null}
        title="Удалить группу?"
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>Отмена</Button>
            <Button
              variant="danger"
              busy={busy}
              onClick={async () => {
                if (!deleting) return;
                setBusy(true);
                await run(async () => {
                  await remove(deleting.id);
                  toast.success(`Группа «${deleting.name}» удалена`);
                });
                setBusy(false);
                setDeleting(null);
              }}
            >
              Удалить
            </Button>
          </>
        }
      >
        <p className="text-[13px]">
          Группа <b>{deleting?.name}</b> будет удалена. Это действие нельзя отменить.
        </p>
      </Dialog>
    </>
  );
}
