# ADR-0006: Секреты — OS keychain через `keyring-core` + зашифрованный fallback-vault

- Статус: Accepted (формат vault детализируется в Phase 3)
- Дата: 2026-11-30
- Этап: Phase 0

## Контекст

Спецификация: Windows Credential Manager, macOS Keychain, Linux Secret Service «при
наличии»; секреты никогда открытым текстом; Portable Mode с безопасным хранением.

Экосистема keyring в 2026 разделена (crates.io, 2026-11-30):

| Crate | Версия | Назначение |
|---|---|---|
| `keyring-core` | 1.1.0 | общий API (`Entry`, `set_default_store`) |
| `windows-native-keyring-store` | 1.1.0 | Windows Credential Manager |
| `apple-native-keyring-store` | 1.0.3 | macOS Keychain |
| `zbus-secret-service-keyring-store` | 1.0.1 | Linux Secret Service через `zbus` (чистый Rust) |
| `dbus-secret-service-keyring-store` | 1.0.1 | то же через libdbus (C) |
| `linux-keyutils-keyring-store` | 1.0.0 | keyring ядра Linux (не переживает перезагрузку) |
| `db-keystore` | 0.6.0 | зашифрованный SQLite через turso |
| `keyring` | 4.2.0 | обёртка совместимости v1 + CLI-примеры (сам автор не советует линковать её с `cli`) |

Все — MIT OR Apache-2.0.

## Решение

1. API — `keyring-core`; хранилища по ОС: `windows-native-keyring-store`,
   `apple-native-keyring-store`, `zbus-secret-service-keyring-store` (без C-зависимости libdbus).
2. Если Secret Service недоступен (headless Linux, WSL, часть оконных менеджеров) и
   в Portable Mode — **зашифрованный vault-файл**: KDF Argon2id (`argon2` 0.6) +
   XChaCha20-Poly1305 (`chacha20poly1305` 0.11), ключ из мастер-пароля пользователя,
   разблокировка на время сессии приложения.
3. Третий режим — «не сохранять»: секрет запрашивается при каждом подключении.
   Это поведение по умолчанию, если пользователь отказался от vault.
4. Во всех режимах: секреты — только в keychain/vault; в SQLite, конфигах, логах, событиях
   IPC и отчётах диагностики их нет. Профиль ссылается на секрет идентификатором.
5. В памяти секреты хранятся в типах с `zeroize`/`secrecy`; `Debug`/`Display` печатают `***`.
6. Passphrase ключей по умолчанию не сохраняется; предпочтительный путь — ssh-agent.

## Рассмотренные альтернативы

- `keyring` 4.x целиком — тянет лишние хранилища; рекомендуемый путь — `keyring-core` + нужные stores.
- `linux-keyutils` как основное хранилище Linux — не переживает перезагрузку.
- `db-keystore` — молодой (0.6), тяжёлая зависимость turso.
- `age` (scrypt) для vault — работоспособно, но Argon2id предпочтительнее как KDF и даёт
  контроль над параметрами.

## Последствия

- macOS: ACL Keychain привязан к подписи приложения → неподписанные dev-сборки будут
  спрашивать доступ; релиз должен быть подписан (Phase 10).
- Vault — наш криптографический код поверх проверенных примитивов: нужны тест-векторы,
  ревью и тест на неверный мастер-пароль/повреждённый файл (Phase 3, Phase 8).
- Мастер-пароль не восстанавливается: потеря = потеря сохранённых секретов (явно сказать в UI).

## Проверка

Прототип `keyring.secret_service` на машине разработки (WSL2):
`org.freedesktop.DBus.Error.ServiceUnknown: The name org.freedesktop.secrets was not
provided by any .service files` — Secret Service отсутствует. Это подтверждает, что
fallback-vault обязателен, а не опционален. Проверка Credential Manager / Keychain —
Phase 3 на соответствующих ОС (CI + ручной чек-лист).
