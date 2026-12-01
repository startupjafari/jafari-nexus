import { useEffect, useState } from 'react';
import { Lock, LockOpen, ShieldCheck } from 'lucide-react';

import { Button } from '../../components/Button';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useProfiles } from '../../stores/profiles';
import { toast } from '../../stores/toasts';
import { VaultDialog } from '../security/VaultDialog';
import { Row, Section } from './SettingsView';

export function SecretsSection() {
  const secrets = useProfiles((s) => s.secrets);
  const [dialog, setDialog] = useState<'create' | 'unlock' | null>(null);
  useEffect(() => {
    useProfiles
      .getState()
      .loadSecrets()
      .catch((e) => toast.error(describeError(e)));
  }, []);
  if (!secrets) return null;
  return (
    <Section title="Хранилище паролей">
      <Row
        label="Системное хранилище"
        hint={
          secrets.keychainAvailable
            ? 'Пароли сохраняются в Keychain / Credential Manager / Secret Service'
            : `Недоступно${secrets.keychainError ? `: ${secrets.keychainError}` : ''}`
        }
      >
        <span
          className={`flex items-center gap-1.5 text-xs ${secrets.keychainAvailable ? 'text-success' : 'text-muted-foreground/70'}`}
        >
          <ShieldCheck size={14} /> {secrets.keychainAvailable ? 'используется' : 'нет'}
        </span>
      </Row>
      <Row
        label="Зашифрованный vault"
        hint={
          !secrets.vaultExists
            ? 'Argon2id + XChaCha20-Poly1305, ключ из мастер-пароля'
            : secrets.vaultUnlocked
              ? 'Разблокирован до выхода из приложения'
              : 'Заблокирован — сохранённые в нём пароли недоступны'
        }
      >
        {!secrets.vaultExists ? (
          <Button onClick={() => setDialog('create')}>Создать</Button>
        ) : secrets.vaultUnlocked ? (
          <Button
            icon={<Lock size={14} />}
            onClick={async () => {
              useProfiles.setState({ secrets: await api.vaultLock() });
            }}
          >
            Заблокировать
          </Button>
        ) : (
          <Button icon={<LockOpen size={14} />} onClick={() => setDialog('unlock')}>
            Разблокировать
          </Button>
        )}
      </Row>
      <Row
        label="Куда сохраняются новые пароли"
        hint="Пароли никогда не пишутся в базу, журналы или конфигурацию"
      >
        <span className="text-xs text-muted-foreground">
          {secrets.active === 'keychain'
            ? 'системное хранилище'
            : secrets.active === 'vault'
              ? 'vault'
              : 'никуда — пароль спрашивается при каждом подключении'}
        </span>
      </Row>
      <VaultDialog
        open={dialog !== null}
        mode={dialog ?? 'unlock'}
        onClose={() => setDialog(null)}
      />
    </Section>
  );
}
