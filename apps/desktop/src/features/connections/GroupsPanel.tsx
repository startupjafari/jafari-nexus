import { useState } from 'react';
import { ArrowDown, ArrowUp, FolderTree, Pencil, Plus, Trash2 } from 'lucide-react';
import type { ConnectionGroup } from '@jafari-nexus/shared-types';

import { Button, IconButton } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { GroupIcon } from '../../components/GroupIcon';
import { describeError } from '../../ipc/errors';
import { useGroups } from '../../stores/groups';
import { toast } from '../../stores/toasts';
import { GroupDialog } from './GroupDialog';
import { EmptyState } from '../../shared/ui/empty-state';
import { useCreateRequest } from '../../stores/ui';
import { ListSkeleton } from '../../components/ListSkeleton';

export function GroupsPanel() {
  const { groups, loaded, create, update, remove, move } = useGroups();
  const [editing, setEditing] = useState<ConnectionGroup | null | 'new'>(null);
  useCreateRequest('group', () => setEditing('new'));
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
      <div className="mb-4 flex items-center justify-between">
        <p className="text-xs text-muted-foreground">Группы серверов: цвет, значок и порядок</p>
        <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditing('new')}>
          Группа
        </Button>
      </div>
      <div>
        {!loaded ? (
          <ListSkeleton />
        ) : groups.length === 0 ? (
          <EmptyState
            icon={<FolderTree size={22} />}
            title="Групп пока нет"
            description="Группы упорядочивают серверы: production, staging, клиенты — с цветом и иконкой."
          />
        ) : (
          <ul aria-label="Группы подключений" className="flex max-w-3xl flex-col gap-2">
            {groups.map((g, i) => (
              <li
                key={g.id}
                className="group flex items-center gap-3 rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10 transition-shadow hover:ring-foreground/20"
              >
                <span
                  className="flex size-9 items-center justify-center rounded-xl"
                  style={{ background: `${g.color}22` }}
                >
                  <GroupIcon icon={g.icon} color={g.color} size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{g.name}</p>
                  {g.description && (
                    <p className="truncate text-xs text-muted-foreground">{g.description}</p>
                  )}
                </div>
                <div className="flex items-center gap-0.5">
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
                    className="hover:bg-destructive/10 hover:text-destructive"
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
