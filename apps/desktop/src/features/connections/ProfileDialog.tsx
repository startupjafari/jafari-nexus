import { useState } from 'react';
import type { SshProfile, SshProfileInput } from '@jafari-nexus/shared-types';

import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { Field, TextInput } from '../../components/Field';
import { describeError, toIpcError } from '../../ipc/errors';
import { useGroups } from '../../stores/groups';
import { defaultProfileInput, toInput, useProfiles } from '../../stores/profiles';

const SELECT =
  'h-8 rounded border border-border bg-surface-2 px-2 text-[13px] text-fg hover:border-border-strong focus:border-accent focus:outline-none';

export function ProfileDialog({
  open,
  initial,
  onClose,
}: {
  open: boolean;
  initial: SshProfile | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      title={initial ? `Сервер «${initial.name}»` : 'Новый сервер'}
      onClose={onClose}
      width={620}
    >
      {open && <ProfileForm key={initial?.id ?? 'new'} initial={initial} onDone={onClose} />}
    </Dialog>
  );
}

function ProfileForm({ initial, onDone }: { initial: SshProfile | null; onDone: () => void }) {
  const groups = useGroups((s) => s.groups);
  const profiles = useProfiles((s) => s.profiles);
  const { create, update } = useProfiles();
  const [v, setV] = useState<SshProfileInput>(initial ? toInput(initial) : defaultProfileInput());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; text: string } | null>(null);
  const set = <K extends keyof SshProfileInput>(k: K, value: SshProfileInput[K]) =>
    setV((old) => ({ ...old, [k]: value }));
  // One hop: a jump host must itself connect directly.
  const jumpCandidates = profiles.filter((p) => p.id !== initial?.id && !p.jumpProfileId);
  const fieldError = (f: string) => (error?.field === f ? error.text : null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const input = { ...v, name: v.name.trim() || v.host.trim() };
      if (initial) await update(initial.id, input);
      else await create(input);
      onDone();
    } catch (err) {
      const ipc = toIpcError(err);
      const field = typeof ipc.details?.field === 'string' ? ipc.details.field : undefined;
      setError({ field, text: describeError(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form noValidate onSubmit={submit} className="grid grid-cols-6 gap-x-3 gap-y-3.5">
      <div className="col-span-6">
        <Field label="Название" hint="Пусто — будет использован адрес" error={fieldError('name')}>
          {(id) => (
            <TextInput
              id={id}
              autoFocus
              value={v.name}
              onChange={(e) => set('name', e.target.value)}
            />
          )}
        </Field>
      </div>
      <div className="col-span-4">
        <Field label="Хост" error={fieldError('host')}>
          {(id) => (
            <TextInput
              id={id}
              required
              value={v.host}
              placeholder="server.example.com или 10.0.0.5"
              onChange={(e) => set('host', e.target.value)}
              className="w-full"
            />
          )}
        </Field>
      </div>
      <div className="col-span-2">
        <Field label="Порт" error={fieldError('port')}>
          {(id) => (
            <TextInput
              id={id}
              type="number"
              min={1}
              max={65535}
              value={v.port}
              onChange={(e) => set('port', Number(e.target.value))}
              className="w-full"
            />
          )}
        </Field>
      </div>
      <div className="col-span-3">
        <Field label="Пользователь" error={fieldError('username')}>
          {(id) => (
            <TextInput
              id={id}
              required
              value={v.username}
              onChange={(e) => set('username', e.target.value)}
              className="w-full"
            />
          )}
        </Field>
      </div>
      <div className="col-span-3">
        <Field label="Группа">
          {(id) => (
            <select
              id={id}
              className={SELECT}
              value={v.groupId ?? ''}
              onChange={(e) => set('groupId', e.target.value || null)}
            >
              <option value="">Без группы</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <div className="col-span-3">
        <Field label="Аутентификация">
          {(id) => (
            <select
              id={id}
              className={SELECT}
              value={v.authMethod}
              onChange={(e) => set('authMethod', e.target.value as SshProfileInput['authMethod'])}
            >
              <option value="password">Пароль</option>
              <option value="key">Файл ключа</option>
              <option value="agent">ssh-agent</option>
            </select>
          )}
        </Field>
      </div>
      <div className="col-span-3">
        <Field label="Jump host" hint="Подключение через промежуточный сервер">
          {(id) => (
            <select
              id={id}
              className={SELECT}
              value={v.jumpProfileId ?? ''}
              onChange={(e) => set('jumpProfileId', e.target.value || null)}
            >
              <option value="">Напрямую</option>
              {jumpCandidates.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.username}@{p.host})
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      {v.authMethod === 'key' && (
        <div className="col-span-6">
          <Field
            label="Путь к приватному ключу"
            hint="Абсолютный путь; парольная фраза спрашивается при подключении и не сохраняется"
            error={fieldError('keyPath')}
          >
            {(id) => (
              <TextInput
                id={id}
                value={v.keyPath}
                placeholder="/home/user/.ssh/id_ed25519"
                onChange={(e) => set('keyPath', e.target.value)}
                className="w-full font-mono"
              />
            )}
          </Field>
        </div>
      )}
      <div className="col-span-2">
        <Field label="Keep-alive, с" hint="0 — выключен" error={fieldError('keepaliveSecs')}>
          {(id) => (
            <TextInput
              id={id}
              type="number"
              min={0}
              max={3600}
              value={v.keepaliveSecs}
              onChange={(e) => set('keepaliveSecs', Number(e.target.value))}
              className="w-full"
            />
          )}
        </Field>
      </div>
      <div className="col-span-2">
        <Field label="Таймаут, с" error={fieldError('connectTimeoutSecs')}>
          {(id) => (
            <TextInput
              id={id}
              type="number"
              min={1}
              max={300}
              value={v.connectTimeoutSecs}
              onChange={(e) => set('connectTimeoutSecs', Number(e.target.value))}
              className="w-full"
            />
          )}
        </Field>
      </div>
      <div className="col-span-2">
        <Field label="TERM" error={fieldError('termType')}>
          {(id) => (
            <TextInput
              id={id}
              value={v.termType}
              onChange={(e) => set('termType', e.target.value)}
              className="w-full"
            />
          )}
        </Field>
      </div>
      <label className="col-span-6 flex items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          checked={v.autoReconnect}
          onChange={(e) => set('autoReconnect', e.target.checked)}
          className="accent-[var(--nx-accent)]"
        />
        Переподключаться автоматически при обрыве связи
      </label>
      {error &&
        ![
          'name',
          'host',
          'port',
          'username',
          'keyPath',
          'keepaliveSecs',
          'connectTimeoutSecs',
          'termType',
        ].includes(error.field ?? '') && (
          <p role="alert" className="col-span-6 text-xs text-danger">
            {error.text}
          </p>
        )}
      <div className="col-span-6 flex justify-end gap-2 pt-1">
        <Button onClick={onDone}>Отмена</Button>
        <Button type="submit" variant="primary" busy={busy}>
          {initial ? 'Сохранить' : 'Создать'}
        </Button>
      </div>
    </form>
  );
}
