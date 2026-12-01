import { useState } from 'react';
import { ArrowDown, ArrowUp, FolderTree, Pencil, Plus, Trash2 } from 'lucide-react';
import type { ConnectionGroup } from '@jafari-nexus/shared-types';

import { confirmDestructive } from '../../app/confirm';
import { contextMenuHandlers, type CtxItem } from '../../app/contextMenu';
import { Button, IconButton } from '../../components/Button';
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

  async function run(action: () => Promise<unknown>) {
    try {
      await action();
    } catch (e) {
      toast.error(describeError(e));
    }
  }

  async function removeGroup(g: ConnectionGroup) {
    const ok = await confirmDestructive({
      title: `Удалить группу «${g.name}»?`,
      message: 'Серверы группы останутся — без группы. Это действие нельзя отменить.',
      action: 'Удалить',
    }).catch((e: unknown) => {
      toast.error(describeError(e));
      return false;
    });
    if (!ok) return;
    await run(async () => {
      await remove(g.id);
      toast.success(`Группа «${g.name}» удалена`);
    });
  }

  const rowMenu = (g: ConnectionGroup): CtxItem[] => [
    { label: 'Изменить…', action: () => setEditing(g) },
    'separator',
    { label: 'Удалить', action: () => removeGroup(g) },
  ];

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
                aria-label={g.name}
                className="group flex items-center gap-3 rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10 transition-shadow hover:ring-foreground/20"
                {...contextMenuHandlers(() => rowMenu(g))}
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
                    onClick={() => void removeGroup(g)}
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
    </>
  );
}
