import { useEffect, useState } from 'react';
import { ArrowLeftRight, Pencil, Play, Plus, Square, Trash2 } from 'lucide-react';
import type {
  TunnelInput,
  TunnelProfile,
  TunnelStatus,
  TunnelType,
} from '@jafari-nexus/shared-types';

import { confirmDestructive } from '../../app/confirm';
import { contextMenuHandlers, type CtxItem } from '../../app/contextMenu';
import { Button, IconButton } from '../../components/Button';
import { Dialog, DialogActions } from '../../components/Dialog';
import { Field, TextInput } from '../../components/Field';
import { api, type Credentials } from '../../ipc/api';
import { describeError, toIpcError } from '../../ipc/errors';
import { useProfiles } from '../../stores/profiles';
import { toast } from '../../stores/toasts';
import { useTunnels } from '../../stores/tunnels';
import { formatSize } from '../files/format';
import { CredentialDialog, HostKeyDialog } from '../terminal/SessionBanner';
import { Choice } from '../../components/Choice';
import { Checkbox } from '../../shared/ui/checkbox';
import { EmptyState } from '../../shared/ui/empty-state';
import { useCreateRequest } from '../../stores/ui';

const KIND_LABEL: Record<TunnelType, string> = {
  local: 'Local (L)',
  remote: 'Remote (R)',
  dynamic: 'SOCKS5 (D)',
};

const STATE: Record<string, { label: string; dot: string }> = {
  stopped: { label: 'остановлен', dot: 'bg-muted-foreground/50' },
  starting: { label: 'запуск…', dot: 'bg-warning' },
  running: { label: 'работает', dot: 'bg-success' },
  reconnecting: { label: 'переподключение…', dot: 'bg-warning' },
  error: { label: 'ошибка', dot: 'bg-destructive' },
};

export function describeTunnel(t: TunnelProfile): string {
  const bind = `${t.bindHost}:${t.bindPort || 'авто'}`;
  if (t.kind === 'local') return `${bind} → ${t.targetHost}:${t.targetPort} (через сервер)`;
  if (t.kind === 'remote')
    return `сервер ${bind} → ${t.targetHost}:${t.targetPort} (на этом компьютере)`;
  return `SOCKS5 на ${bind}`;
}

const isLoopback = (h: string) => h === 'localhost' || h === '::1' || /^127\./.test(h);

export function TunnelsPanel() {
  const { tunnels, statuses, load } = useTunnels();
  const profiles = useProfiles((s) => s.profiles);
  const [editing, setEditing] = useState<TunnelProfile | null | 'new'>(null);
  useCreateRequest('tunnel', () => setEditing('new'));
  const [prompt, setPrompt] = useState<{
    tunnel: TunnelProfile;
    kind: 'hostkey' | 'password';
  } | null>(null);

  useEffect(() => {
    load().catch((e) => toast.error(describeError(e)));
  }, [load]);

  const start = async (t: TunnelProfile, credentials: Credentials | null = null) => {
    try {
      await api.tunnelStart(t.id, credentials);
    } catch (e) {
      toast.error(describeError(e));
    }
  };
  const stop = (t: TunnelProfile) =>
    api.tunnelStop(t.id).catch((e) => toast.error(describeError(e)));
  const removeTunnel = async (t: TunnelProfile) => {
    const ok = await confirmDestructive({
      title: `Удалить туннель «${t.name}»?`,
      message: 'Туннель будет остановлен и удалён.',
      action: 'Удалить',
    }).catch((e: unknown) => {
      toast.error(describeError(e));
      return false;
    });
    if (ok) await api.tunnelDelete(t.id).catch((e) => toast.error(describeError(e)));
  };
  /** Running (or getting there): stop is offered, editing is not. */
  const isActive = (t: TunnelProfile) => {
    const state = useTunnels.getState().statuses[t.id]?.state ?? 'stopped';
    return state !== 'stopped' && state !== 'error';
  };
  const rowMenu = (t: TunnelProfile): CtxItem[] => [
    isActive(t)
      ? { label: 'Остановить', action: () => stop(t) }
      : { label: 'Запустить', action: () => start(t) },
    'separator',
    !isActive(t) && { label: 'Изменить…', action: () => setEditing(t) },
    'separator',
    { label: 'Удалить', action: () => removeTunnel(t) },
  ];
  // Errors that need the user open the right dialog (once per new error).
  useEffect(
    () =>
      useTunnels.subscribe((st, prev) => {
        for (const t of st.tunnels) {
          const now = st.statuses[t.id];
          if (now?.state !== 'error' || now === prev.statuses[t.id] || !now.error) continue;
          const code = now.error.code;
          if (code === 'ssh.hostkey_unknown') setPrompt({ tunnel: t, kind: 'hostkey' });
          if (code === 'ssh.password_required' || code === 'ssh.auth_failed')
            setPrompt({ tunnel: t, kind: 'password' });
        }
      }),
    [],
  );

  const profileName = (id: string) => profiles.find((p) => p.id === id)?.name ?? '—';
  const promptStatus = prompt ? statuses[prompt.tunnel.id] : undefined;

  return (
    <>
      <div className="mb-4 flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          Перенаправление портов через SSH. Каждый туннель держит своё соединение и переподключается
          при обрыве.
        </p>
        <Button
          variant="primary"
          icon={<Plus size={14} />}
          disabled={profiles.length === 0}
          onClick={() => setEditing('new')}
        >
          Туннель
        </Button>
      </div>
      {tunnels.length === 0 ? (
        <EmptyState
          icon={<ArrowLeftRight size={22} />}
          title={profiles.length === 0 ? 'Сначала добавьте SSH-сервер' : 'Туннелей пока нет'}
          description="Туннель пробрасывает порт через SSH: база данных за сервером становится доступной на 127.0.0.1, или сервер получает прокси SOCKS5."
        />
      ) : (
        <ul className="flex max-w-4xl flex-col gap-2" aria-label="Туннели">
          {tunnels.map((t) => {
            const st: TunnelStatus | undefined = statuses[t.id];
            const state = st?.state ?? 'stopped';
            const active = state !== 'stopped' && state !== 'error';
            return (
              <li
                key={t.id}
                className="group rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10"
                aria-label={t.name}
                {...contextMenuHandlers(() => rowMenu(t))}
              >
                <div className="flex items-center gap-3">
                  <span
                    className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${state === 'running' ? 'bg-success/10 text-success' : 'bg-primary/10 text-primary'}`}
                    aria-hidden
                  >
                    <ArrowLeftRight size={17} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">
                      {t.name}{' '}
                      <span className="text-xs font-normal text-muted-foreground">
                        · {KIND_LABEL[t.kind]} · {profileName(t.profileId)}
                      </span>
                    </p>
                    <p className="truncate font-mono text-xs text-muted-foreground">
                      {describeTunnel(t)}
                    </p>
                  </div>
                  <span
                    className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground"
                    role="status"
                  >
                    <span className={`size-1.5 rounded-full ${STATE[state]?.dot}`} />
                    {STATE[state]?.label}
                    {st?.listening && state === 'running' && (
                      <span className="font-mono">· {st.listening}</span>
                    )}
                  </span>
                  {active ? (
                    <Button size="sm" icon={<Square size={11} />} onClick={() => void stop(t)}>
                      Стоп
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Play size={11} />}
                      onClick={() => void start(t)}
                    >
                      Старт
                    </Button>
                  )}
                  <IconButton
                    label={`Изменить ${t.name}`}
                    icon={<Pencil size={14} />}
                    disabled={active}
                    onClick={() => setEditing(t)}
                  />
                  <IconButton
                    label={`Удалить ${t.name}`}
                    icon={<Trash2 size={14} />}
                    className="hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => void removeTunnel(t)}
                  />
                </div>
                {state === 'running' && st && (
                  <p className="mt-2 pl-12 text-[11px] text-muted-foreground">
                    соединений: {st.stats.active} активных / {st.stats.total} всего
                    {st.stats.failed > 0 && ` · отказов ${st.stats.failed}`} · ↑{' '}
                    {formatSize(st.stats.bytesOut)} ↓ {formatSize(st.stats.bytesIn)}
                  </p>
                )}
                {state === 'error' && st?.error && (
                  <p
                    role="alert"
                    className="mt-2 ml-12 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {describeError(st.error)}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <TunnelDialog
        open={editing !== null}
        initial={editing === 'new' ? null : editing}
        onClose={() => setEditing(null)}
      />
      {prompt && promptStatus?.error && (
        <>
          <HostKeyDialog
            open={prompt.kind === 'hostkey'}
            error={promptStatus.error}
            onClose={() => setPrompt(null)}
            onTrusted={() => {
              const t = prompt.tunnel;
              setPrompt(null);
              void start(t);
            }}
          />
          <CredentialDialog
            open={prompt.kind === 'password'}
            kind="password"
            who={`${String(promptStatus.error.details?.username)}@${String(promptStatus.error.details?.host)}`}
            failed={promptStatus.error.code === 'ssh.auth_failed'}
            onClose={() => setPrompt(null)}
            onSubmit={(secret, save) => {
              const t = prompt.tunnel;
              setPrompt(null);
              const via = promptStatus.error?.details?.viaJump === true;
              void start(
                t,
                via
                  ? { jumpPassword: secret, savePassword: save }
                  : { password: secret, savePassword: save },
              );
            }}
          />
        </>
      )}
    </>
  );
}

function TunnelDialog({
  open,
  initial,
  onClose,
}: {
  open: boolean;
  initial: TunnelProfile | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      title={initial ? `Туннель «${initial.name}»` : 'Новый туннель'}
      onClose={onClose}
      width={560}
    >
      {open && <TunnelForm key={initial?.id ?? 'new'} initial={initial} onDone={onClose} />}
    </Dialog>
  );
}

function TunnelForm({ initial, onDone }: { initial: TunnelProfile | null; onDone: () => void }) {
  const profiles = useProfiles((s) => s.profiles);
  const [v, setV] = useState<TunnelInput>(
    initial
      ? { ...initial }
      : {
          name: '',
          profileId: profiles[0]?.id ?? '',
          kind: 'local',
          bindHost: '127.0.0.1',
          bindPort: 0,
          targetHost: '127.0.0.1',
          targetPort: 0,
          autoStart: false,
        },
  );
  const [error, setError] = useState<{ field?: string; text: string } | null>(null);
  const [portFree, setPortFree] = useState<boolean | null>(null);
  const set = <K extends keyof TunnelInput>(k: K, val: TunnelInput[K]) => {
    setV((o) => ({ ...o, [k]: val }));
    if (k === 'bindPort' || k === 'bindHost') setPortFree(null);
  };
  const fieldError = (f: string) => (error?.field === f ? error.text : null);
  const localListen = v.kind !== 'remote';

  return (
    <form
      noValidate
      className="grid grid-cols-6 gap-x-3 gap-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        try {
          if (initial) await api.tunnelUpdate(initial.id, v);
          else await api.tunnelCreate(v);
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
      <div className="col-span-3">
        <Field label="Название" error={fieldError('name')}>
          {(id) => (
            <TextInput
              id={id}
              className="w-full"
              value={v.name}
              onChange={(e) => set('name', e.target.value)}
            />
          )}
        </Field>
      </div>
      <div className="col-span-3">
        <Field label="SSH-сервер" error={fieldError('profileId')}>
          {(id) => (
            <Choice
              id={id}
              value={v.profileId}
              onChange={(pid) => set('profileId', pid)}
              options={profiles.map((p) => ({ value: p.id, label: p.name }))}
            />
          )}
        </Field>
      </div>
      <div className="col-span-6">
        <Field label="Тип">
          {(id) => (
            <Choice<TunnelType>
              id={id}
              value={v.kind}
              onChange={(k) => set('kind', k)}
              options={[
                { value: 'local', label: 'Local — порт здесь ведёт к адресу, доступному серверу' },
                {
                  value: 'remote',
                  label: 'Remote — порт на сервере ведёт к адресу на этом компьютере',
                },
                { value: 'dynamic', label: 'SOCKS5 — прокси через сервер' },
              ]}
            />
          )}
        </Field>
      </div>
      <div className="col-span-3">
        <Field
          label={localListen ? 'Слушать (этот компьютер)' : 'Слушать (на сервере)'}
          error={fieldError('bindHost')}
        >
          {(id) => (
            <TextInput
              id={id}
              className="w-full font-mono"
              value={v.bindHost}
              onChange={(e) => set('bindHost', e.target.value)}
            />
          )}
        </Field>
      </div>
      <div className="col-span-3">
        <Field
          label="Порт"
          hint={
            v.kind === 'remote'
              ? '0 — выберет сервер'
              : portFree === null
                ? undefined
                : portFree
                  ? 'свободен'
                  : 'занят'
          }
          error={fieldError('bindPort')}
        >
          {(id) => (
            <div className="flex gap-1">
              <TextInput
                id={id}
                type="number"
                className="w-full"
                value={v.bindPort}
                onChange={(e) => set('bindPort', Number(e.target.value))}
              />
              {localListen && (
                <Button
                  size="sm"
                  onClick={async () => {
                    try {
                      setPortFree(await api.tunnelCheckPort(v.bindHost, v.bindPort));
                    } catch (e) {
                      toast.error(describeError(e));
                    }
                  }}
                >
                  Проверить
                </Button>
              )}
            </div>
          )}
        </Field>
      </div>
      {v.kind !== 'dynamic' && (
        <>
          <div className="col-span-4">
            <Field
              label={
                v.kind === 'local' ? 'Цель (как её видит сервер)' : 'Цель (на этом компьютере)'
              }
              error={fieldError('targetHost')}
            >
              {(id) => (
                <TextInput
                  id={id}
                  className="w-full font-mono"
                  value={v.targetHost}
                  onChange={(e) => set('targetHost', e.target.value)}
                />
              )}
            </Field>
          </div>
          <div className="col-span-2">
            <Field label="Порт цели" error={fieldError('targetPort')}>
              {(id) => (
                <TextInput
                  id={id}
                  type="number"
                  className="w-full"
                  value={v.targetPort}
                  onChange={(e) => set('targetPort', Number(e.target.value))}
                />
              )}
            </Field>
          </div>
        </>
      )}
      {!isLoopback(v.bindHost) && (
        <p
          role="alert"
          className="col-span-6 rounded-xl bg-warning/10 px-3 py-2.5 text-warning-foreground dark:text-foreground text-xs"
        >
          Адрес {v.bindHost} не loopback: туннель будет доступен{' '}
          {localListen
            ? 'другим устройствам в сети'
            : 'с других машин, если сервер это разрешает (GatewayPorts)'}
          .{v.kind === 'dynamic' && ' Открытый SOCKS-прокси без пароля опасен.'}
        </p>
      )}
      <label className="col-span-6 flex items-center gap-2 text-[13px]">
        <Checkbox checked={v.autoStart} onCheckedChange={(c) => set('autoStart', c === true)} />
        Запускать вместе с приложением (нужен сохранённый пароль, агент или ключ без парольной
        фразы)
      </label>
      {error && !error.field && (
        <p role="alert" className="col-span-6 text-xs text-destructive">
          {error.text}
        </p>
      )}
      <DialogActions
        className="col-span-6"
        primary={{ label: initial ? 'Сохранить' : 'Создать', submit: true }}
        cancel={onDone}
      />
    </form>
  );
}
