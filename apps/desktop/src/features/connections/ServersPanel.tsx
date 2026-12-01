import { useState } from 'react';
import { KeyRound, Pencil, Play, Plus, Server, Star, Trash2 } from 'lucide-react';
import type { SshProfile } from '@jafari-nexus/shared-types';

import { Button, IconButton } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { GroupIcon } from '../../components/GroupIcon';
import { EmptyState } from '../../shared/ui/empty-state';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useGroups } from '../../stores/groups';
import { useProfiles } from '../../stores/profiles';
import { useLayout } from '../../stores/layout';
import { toast } from '../../stores/toasts';
import { useUi, useCreateRequest } from '../../stores/ui';
import { ProfileDialog } from './ProfileDialog';
import { ListSkeleton } from '../../components/ListSkeleton';

const AUTH_LABEL = { password: 'пароль', key: 'ключ', agent: 'agent' } as const;

export function ServersPanel() {
  const { profiles, loaded, remove } = useProfiles();
  const groups = useGroups((s) => s.groups);
  const [editing, setEditing] = useState<SshProfile | null | 'new'>(null);
  useCreateRequest('server', () => setEditing('new'));
  const [deleting, setDeleting] = useState<SshProfile | null>(null);

  async function connect(p: SshProfile) {
    useUi.getState().setView('terminals');
    await useLayout.getState().newTab({ type: 'ssh', profileId: p.id });
  }

  const favorites = profiles.filter((p) => p.favorite);
  const sections = [
    ...(favorites.length
      ? [
          {
            group: { id: '__fav', name: 'Избранное', icon: 'star', color: '#fbbf24' },
            items: favorites,
          },
        ]
      : []),
    ...groups.map((g) => ({ group: g, items: profiles.filter((p) => p.groupId === g.id) })),
    {
      group: null,
      items: profiles.filter((p) => !p.groupId || !groups.some((g) => g.id === p.groupId)),
    },
  ].filter((s) => s.items.length > 0);

  return (
    <>
      <div className="mb-4 flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          SSH-профили. Пароли — только в системном хранилище или зашифрованном vault.
        </p>
        <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditing('new')}>
          Сервер
        </Button>
      </div>
      {!loaded ? (
        <ListSkeleton />
      ) : profiles.length === 0 ? (
        <EmptyState
          icon={<Server size={22} />}
          title="Серверов пока нет"
          description="Добавьте первый SSH-сервер: адрес, пользователя и способ входа. При первом подключении Nexus покажет отпечаток ключа сервера для проверки."
          action={
            <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditing('new')}>
              Добавить сервер
            </Button>
          }
        />
      ) : (
        <div className="flex max-w-4xl flex-col gap-5">
          {sections.map(({ group, items }) => (
            <section key={group?.id ?? 'none'} aria-label={group?.name ?? 'Без группы'}>
              <h3 className="mb-2 flex items-center gap-1.5 px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                {group ? (
                  <GroupIcon icon={group.icon} color={group.color} size={13} />
                ) : (
                  <Server size={13} />
                )}
                {group?.name ?? 'Без группы'}
              </h3>
              <ul className="flex flex-col gap-2">
                {items.map((p) => {
                  const jump = p.jumpProfileId && profiles.find((x) => x.id === p.jumpProfileId);
                  return (
                    <li
                      key={p.id}
                      className="group flex items-center gap-3 rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10 transition-shadow hover:ring-foreground/20"
                      onDoubleClick={() => void connect(p)}
                    >
                      <span
                        className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"
                        aria-hidden
                      >
                        <Server size={17} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-2 truncate font-medium">
                          {p.name}
                          {p.favorite && (
                            <Star size={12} className="shrink-0 fill-warning text-warning" />
                          )}
                        </p>
                        <p className="truncate font-mono text-xs text-muted-foreground">
                          {p.username}@{p.host}
                          {p.port !== 22 && `:${p.port}`}
                          {jump && ` · через ${jump.name}`} · {AUTH_LABEL[p.authMethod]}
                          {p.passwordSaved && ' · пароль сохранён'}
                        </p>
                      </div>
                      <div className="flex items-center gap-0.5">
                        <IconButton
                          label={
                            p.favorite
                              ? `Убрать «${p.name}» из избранного`
                              : `В избранное «${p.name}»`
                          }
                          icon={
                            <Star
                              size={14}
                              className={p.favorite ? 'fill-warning text-warning' : ''}
                            />
                          }
                          aria-pressed={p.favorite}
                          onClick={async () => {
                            try {
                              await api.profileSetFavorite(p.id, !p.favorite);
                            } catch (e) {
                              toast.error(describeError(e));
                            }
                          }}
                        />
                        {p.passwordSaved && (
                          <IconButton
                            label={`Забыть пароль «${p.name}»`}
                            icon={<KeyRound size={14} />}
                            onClick={async () => {
                              try {
                                await api.profileForgetPassword(p.id);
                                toast.success('Сохранённый пароль удалён');
                              } catch (e) {
                                toast.error(describeError(e));
                              }
                            }}
                          />
                        )}
                        <IconButton
                          label={`Изменить «${p.name}»`}
                          icon={<Pencil size={14} />}
                          onClick={() => setEditing(p)}
                        />
                        <IconButton
                          label={`Удалить «${p.name}»`}
                          icon={<Trash2 size={14} />}
                          className="hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => setDeleting(p)}
                        />
                        <Button
                          size="sm"
                          variant="primary"
                          icon={<Play size={12} />}
                          onClick={() => void connect(p)}
                        >
                          Подключить
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}

      <ProfileDialog
        open={editing !== null}
        initial={editing === 'new' ? null : editing}
        onClose={() => setEditing(null)}
      />
      <Dialog
        open={deleting !== null}
        title="Удалить сервер?"
        onClose={() => setDeleting(null)}
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>Отмена</Button>
            <Button
              variant="danger"
              onClick={async () => {
                if (!deleting) return;
                try {
                  await remove(deleting.id);
                  toast.success(`Сервер «${deleting.name}» удалён`);
                } catch (e) {
                  toast.error(describeError(e));
                }
                setDeleting(null);
              }}
            >
              Удалить
            </Button>
          </>
        }
      >
        <p className="text-[13px]">
          Профиль <b>{deleting?.name}</b> и его сохранённый пароль будут удалены. Доверенные ключи
          хоста останутся в Known hosts.
        </p>
      </Dialog>
    </>
  );
}
