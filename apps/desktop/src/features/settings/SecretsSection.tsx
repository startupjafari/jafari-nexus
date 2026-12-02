import { useEffect, useState } from 'react';
import { Lock, LockOpen, ShieldCheck } from 'lucide-react';

import { Button } from '../../components/Button';
import { api } from '../../ipc/api';
import { describeError } from '../../ipc/errors';
import { useProfiles } from '../../stores/profiles';
import { toast } from '../../stores/toasts';
import { VaultDialog } from '../security/VaultDialog';
import { Row, Section } from './SettingsView';
import { Badge } from '../../shared/ui/badge';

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
    <Section title="Хранилище паролей" subtitle="Где Jafari Terminal хранит сохранённые пароли SSH">
      <Row
        label="Системное хранилище"
        hint={
          secrets.keychainAvailable
            ? 'Пароли сохраняются в Keychain / Credential Manager / Secret Service'
            : `Недоступно${secrets.keychainError ? `: ${secrets.keychainError}` : ''}`
        }
      >
        <Badge variant={secrets.keychainAvailable ? 'success' : 'secondary'}>
          <ShieldCheck size={12} /> {secrets.keychainAvailable ? 'используется' : 'недоступно'}
        </Badge>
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
          <Button variant="primary" onClick={() => setDialog('create')}>
            Создать vault
          </Button>
        ) : secrets.vaultUnlocked ? (
          <Button
            icon={<Lock size={16} />}
            onClick={async () => {
              useProfiles.setState({ secrets: await api.vaultLock() });
            }}
          >
            Заблокировать
          </Button>
        ) : (
          <Button icon={<LockOpen size={16} />} onClick={() => setDialog('unlock')}>
            Разблокировать
          </Button>
        )}
      </Row>
      <Row
        label="Куда сохраняются новые пароли"
        hint="Пароли никогда не пишутся в базу, журналы или конфигурацию"
      >
        <Badge variant={secrets.active ? 'default' : 'warning'}>
          {secrets.active === 'keychain'
            ? 'системное хранилище'
            : secrets.active === 'vault'
              ? 'vault'
              : 'никуда — пароль спрашивается каждый раз'}
        </Badge>
      </Row>
      <VaultDialog
        open={dialog !== null}
        mode={dialog ?? 'unlock'}
        onClose={() => setDialog(null)}
      />
    </Section>
  );
}
