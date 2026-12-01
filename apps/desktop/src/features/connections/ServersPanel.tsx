import { useState } from 'react';
import { KeyRound, Pencil, Play, Plus, Server, Star, Trash2 } from 'lucide-react';
import type { SshProfile } from '@jafari-nexus/shared-types';

import { confirmDestructive } from '../../app/confirm';
import { contextMenuHandlers, type CtxItem } from '../../app/contextMenu';
import { Button, IconButton } from '../../components/Button';
import { GroupIcon } from '../../components/GroupIcon';
import { EmptyState } from '../../shared/ui/empty-state';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useFiles } from '../../stores/files';
import { useGroups } from '../../stores/groups';
import { toInput, useProfiles } from '../../stores/profiles';
import { useLayout } from '../../stores/layout';
import { useSessions } from '../../stores/sessions';
import { toast } from '../../stores/toasts';
import { useUi, useCreateRequest } from '../../stores/ui';
import { ProfileDialog } from './ProfileDialog';
import { ListSkeleton } from '../../components/ListSkeleton';

const AUTH_LABEL = { password: 'пароль', key: 'ключ', agent: 'agent' } as const;

const fail = (e: unknown) => toast.error(describeError(e));

async function connect(p: SshProfile) {
  useUi.getState().setView('terminals');
  await useLayout.getState().newTab({ type: 'ssh', profileId: p.id });
}

/** Runs `f` once the session is connected; gives up when it ends or closes. */
function whenConnected(sessionId: string, f: () => void) {
  const settled = () => {
    const s = useSessions.getState().sessions[sessionId];
    if (s?.state === 'connected') f();
    return !s || s.state === 'connected' || s.state === 'disconnected';
  };
  if (settled()) return;
  const stop = useSessions.subscribe(() => {
    if (settled()) stop();
  });
}

/** SFTP over a connected session to the server; connects in a new tab first if there is none. */
async function openSftp(p: SshProfile) {
  const show = (sessionId: string) => {
    useUi.getState().setView('files');
    return useFiles.getState().openFor(sessionId);
  };
  const ofProfile = () =>
    Object.values(useSessions.getState().sessions).filter(
      (s) => s.kind.type === 'ssh' && s.kind.profileId === p.id,
    );
  const ready = ofProfile().find((s) => s.state === 'connected');
  if (ready) return show(ready.id);
  const before = new Set(ofProfile().map((s) => s.id));
  await connect(p);
  // A failed start was already reported; otherwise wait for the login to finish.
  const fresh = ofProfile().find((s) => !before.has(s.id));
  if (fresh) whenConnected(fresh.id, () => void show(fresh.id));
}

async function setFavorite(p: SshProfile, favorite: boolean) {
  try {
    await api.profileSetFavorite(p.id, favorite);
  } catch (e) {
    fail(e);
  }
}

async function forgetPassword(p: SshProfile) {
  try {
    await api.profileForgetPassword(p.id);
    toast.success('Сохранённый пароль удалён');
  } catch (e) {
    fail(e);
  }
}

async function moveToGroup(p: SshProfile, groupId: string | null) {
  try {
    await useProfiles.getState().update(p.id, { ...toInput(p), groupId });
  } catch (e) {
    fail(e);
  }
}

/** A new profile with the same settings (the saved password is not copied). */
async function duplicate(p: SshProfile) {
  try {
    const copy = await useProfiles
      .getState()
      .create({ ...toInput(p), name: `${p.name} (копия)`.slice(0, 100) });
    toast.success(`Создана копия «${copy.name}»`);
  } catch (e) {
    fail(e);
  }
}

async function removeProfile(p: SshProfile) {
  const ok = await confirmDestructive({
    title: `Удалить сервер «${p.name}»?`,
    message:
      'Профиль и его сохранённый пароль будут удалены. Доверенные ключи хоста останутся в Known hosts.',
    action: 'Удалить',
  }).catch((e: unknown) => {
    fail(e);
    return false;
  });
  if (!ok) return;
  try {
    await useProfiles.getState().remove(p.id);
    toast.success(`Сервер «${p.name}» удалён`);
  } catch (e) {
    fail(e);
  }
}

export function ServersPanel() {
  const { profiles, loaded } = useProfiles();
  const groups = useGroups((s) => s.groups);
  const [editing, setEditing] = useState<SshProfile | null | 'new'>(null);
  useCreateRequest('server', () => setEditing('new'));

  const rowMenu = (p: SshProfile): CtxItem[] => [
    { label: 'Подключить', action: () => connect(p) },
    { label: 'Открыть SFTP', action: () => openSftp(p) },
    'separator',
    { label: 'Изменить…', action: () => setEditing(p) },
    { label: 'Дублировать', action: () => duplicate(p) },
    {
      label: p.favorite ? 'Убрать из избранного' : 'В избранное',
      action: () => setFavorite(p, !p.favorite),
    },
    groups.length > 0 && {
      label: 'Переместить в группу',
      items: [
        {
          label: 'Без группы',
          checked: !groups.some((g) => g.id === p.groupId),
          action: () => moveToGroup(p, null),
        },
        ...groups.map((g) => ({
          label: g.name,
          checked: p.groupId === g.id,
          action: () => moveToGroup(p, g.id),
        })),
      ],
    },
    p.passwordSaved && { label: 'Забыть пароль', action: () => forgetPassword(p) },
    'separator',
    { label: 'Удалить', action: () => removeProfile(p) },
  ];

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
                      aria-label={p.name}
                      className="group flex items-center gap-3 rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10 transition-shadow hover:ring-foreground/20"
                      onDoubleClick={() => void connect(p)}
                      // Right click, or Shift+F10 / the Menu key on the row's buttons.
                      {...contextMenuHandlers(() => rowMenu(p))}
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
                          onClick={() => void setFavorite(p, !p.favorite)}
                        />
                        {p.passwordSaved && (
                          <IconButton
                            label={`Забыть пароль «${p.name}»`}
                            icon={<KeyRound size={14} />}
                            onClick={() => void forgetPassword(p)}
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
                          onClick={() => void removeProfile(p)}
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
    </>
  );
}
