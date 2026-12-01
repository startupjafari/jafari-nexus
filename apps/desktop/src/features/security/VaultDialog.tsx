import { useState } from 'react';

import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { Field, TextInput } from '../../components/Field';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useProfiles } from '../../stores/profiles';

export const MIN_MASTER = 8;

/** Create (`mode="create"`) or unlock the encrypted vault. */
export function VaultDialog({
  open,
  mode,
  onClose,
  onDone,
}: {
  open: boolean;
  mode: 'create' | 'unlock';
  onClose: () => void;
  onDone?: () => void;
}) {
  return (
    <Dialog
      open={open}
      title={mode === 'create' ? 'Создать хранилище паролей' : 'Разблокировать хранилище паролей'}
      onClose={onClose}
      width={460}
    >
      {open && <VaultForm mode={mode} onCancel={onClose} onDone={() => (onDone ?? onClose)()} />}
    </Dialog>
  );
}

function VaultForm({
  mode,
  onCancel,
  onDone,
}: {
  mode: 'create' | 'unlock';
  onCancel: () => void;
  onDone: () => void;
}) {
  const [master, setMaster] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (mode === 'create') {
      if ([...master].length < MIN_MASTER) return setError(`Минимум ${MIN_MASTER} символов`);
      if (master !== repeat) return setError('Пароли не совпадают');
    }
    setBusy(true);
    try {
      const status =
        mode === 'create' ? await api.vaultCreate(master) : await api.vaultUnlock(master);
      useProfiles.setState({ secrets: status });
      setMaster('');
      setRepeat('');
      onDone();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3.5">
      {mode === 'create' && (
        <p className="text-[13px] text-muted-foreground">
          Системное хранилище (Keychain / Credential Manager / Secret Service) недоступно, поэтому
          пароли шифруются в файле ключом из мастер-пароля (Argon2id + XChaCha20-Poly1305).
          <b className="text-foreground"> Мастер-пароль нельзя восстановить</b> — при его потере
          сохранённые пароли придётся ввести заново.
        </p>
      )}
      <Field label="Мастер-пароль" error={error}>
        {(id) => (
          <TextInput
            id={id}
            type="password"
            autoFocus
            autoComplete={mode === 'create' ? 'new-password' : 'current-password'}
            value={master}
            onChange={(e) => setMaster(e.target.value)}
          />
        )}
      </Field>
      {mode === 'create' && (
        <Field label="Повторите мастер-пароль">
          {(id) => (
            <TextInput
              id={id}
              type="password"
              autoComplete="new-password"
              value={repeat}
              onChange={(e) => setRepeat(e.target.value)}
            />
          )}
        </Field>
      )}
      <div className="flex justify-end gap-2 pt-1">
        <Button onClick={onCancel}>Отмена</Button>
        <Button type="submit" variant="primary" busy={busy}>
          {mode === 'create' ? 'Создать' : 'Разблокировать'}
        </Button>
      </div>
    </form>
  );
}
