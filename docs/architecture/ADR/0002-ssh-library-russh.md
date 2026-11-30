# ADR-0002: SSH/SFTP — `russh` + `russh-sftp`

- Статус: Accepted
- Дата: 2026-11-30
- Этап: Phase 0

## Контекст

Нужна проверенная Rust-библиотека SSH-клиента с: проверкой host key, password/key/agent
auth, passphrase, PTY-каналами, SFTP, local/remote/dynamic forwarding, jump host,
keep-alive, современными алгоритмами, поддержкой Windows/Linux/macOS и совместимой
лицензией. Собственный SSH-протокол писать запрещено.

### Кандидаты (данные crates.io на 2026-11-30)

| Crate | Версия / дата | Лицензия | Модель | Ключевые факты |
|---|---|---|---|---|
| **russh** | 0.65.4 / 2026-11-21 | Apache-2.0 | чистый Rust, async (Tokio) | клиент+сервер; agent: Unix socket, Windows named pipe, Pageant (проверено по исходникам); forwarding: direct-tcpip, tcpip-forward, streamlocal; `connect_stream` для jump host; MSRV 1.89; ~5.4 млн загрузок за 90 дней |
| **russh-sftp** | 4.0.0 / 2026-11-21 | Apache-2.0 | async поверх канала russh | `SftpSession`, `File: AsyncRead + AsyncWrite + AsyncSeek`, rename/remove/symlink/metadata/statvfs |
| ssh2 | 0.9.7 / 2026-11-05 | MIT OR Apache-2.0 | биндинги к libssh2 (C) | блокирующий API → поток на сессию; C-зависимость и OpenSSL на Unix; набор алгоритмов ограничен libssh2 |
| libssh-rs | 0.3.8 / 2026-07-05 | MIT (биндинги) | биндинги к libssh (C) | сама libssh — **LGPL-2.1**: обязательства при статической линковке; мало пользователей (~41 тыс. загрузок / 90 дней) |
| openssh | 0.11.6 / 2025-12-03 | MIT OR Apache-2.0 | обёртка над системным `ssh` (ControlMaster) | **только Unix**, зависит от установленного OpenSSH, проверку host key и промпты делает сам `ssh` — несовместимо с нашим UI |
| async-ssh2-tokio | 0.14.0 | поле `license` нестандартное | обёртка над russh | лишний слой, лицензия не проходит политику ADR-0011 |
| thrussh | 0.49.0 | Apache-2.0 | исторический предшественник russh | малое использование, нет причин выбирать |

### Алгоритмы russh 0.65.4 по умолчанию (`Preferred::DEFAULT`, из исходников)

- KEX: `mlkem768x25519-sha256` (гибрид с ML-KEM), `curve25519-sha256`, DH group-exchange/14–18 на SHA-256/512; strict-kex (`kex-strict-*-v00@openssh.com`, защита от Terrapin) поддерживается.
- Шифры: `chacha20-poly1305@openssh.com`, `aes256-gcm`, `aes*-ctr`. CBC в умолчаниях нет.
- MAC: `hmac-sha2-512/256(-etm)`. SHA-1 MAC в умолчаниях нет.
- Host keys: ed25519, ecdsa p256/384/521, rsa-sha2-512/256 и **последним — `ssh-rsa` (SHA-1)**.
- Host-сертификаты по умолчанию не согласуются (`host_key_certificates` пуст).
- Сжатие: `none` первым; zlib — только с feature `flate2` (включена по умолчанию).

## Решение

1. SSH-клиент — **russh 0.65.x**, SFTP — **russh-sftp 4.x**.
2. russh скрыт за crate `jafari-ssh`: его типы не выходят в IPC/UI/CLI. Это
   ограничивает стоимость возможной замены и breaking changes ветки 0.x.
3. Конфигурация алгоритмов в продукте:
   - убрать `ssh-rsa` (SHA-1) из списка host-key алгоритмов по умолчанию;
     разрешать только в профиле с явным флагом «legacy» и предупреждением;
   - фича `des` и `dsa` не включаются;
   - сжатие выключено по умолчанию (проверить в Phase 3 сборку без `flate2`:
     меньше поверхность атаки, см. RUSTSEC-2026-0493).
4. Крипто-бэкенд — `aws-lc-rs` (default). Если на Windows/macOS в CI сборка
   `aws-lc-sys` создаст проблемы — переключение на feature `ring` отдельным решением.
5. Обновления russh — не реже раза в месяц и в течение 7 дней после выхода
   advisory (ADR-0011).

## Последствия

- Плюсы: чистый Rust (нет C SSH-стека), единый async-рантайм с остальным Core,
  все нужные сценарии доступны через один API, активное сопровождение.
- Риски:
  - ветка 0.x — API ломается между минорными версиями → фиксируем минорную версию,
    апгрейд отдельной задачей с прогоном интеграционных тестов;
  - частые security-исправления: 6 advisory за 2026 год (RUSTSEC-2026-0154, -0492,
    -0493, -0494, -0495, -0496), все исправлены до 0.65.0, плюс RUSTSEC-2024-0450.
    Класс — DoS/исчерпание памяти и одна ошибка в маршрутизации callback'ов.
    Требуется cargo-deny в CI и быстрые обновления;
  - в `connect_stream` канал session → handle неограниченный (`unbounded_channel`):
    Core обязан вычитывать события без задержек; проверить флуд-тестом в Phase 8.
- Поддержка Windows-агента (named pipe `\\.\pipe\openssh-ssh-agent`, Pageant)
  подтверждена только чтением исходников; runtime-проверка на Windows — Phase 3 / CI.

## Проверка

Прототип `prototypes/phase0-core` против реального OpenSSH 9.7 (Docker, Linux),
итог финального прогона: 21 PASS / 0 FAIL / 3 INFO. Для SSH:

| Проверка | Результат |
|---|---|
| Неизвестный host key отклонён, отпечаток доступен для UI | PASS |
| SHA256-отпечаток побайтно совпадает с `ssh-keygen -lf` | PASS |
| Изменившийся ключ отклонён и отличим от «неизвестного» | PASS |
| Согласовано: `curve25519-sha256` / `chacha20-poly1305` / `hmac-sha2-512-etm` / `ssh-ed25519` | PASS |
| Password ok / неверный пароль + повтор на том же соединении | PASS |
| Зашифрованный ed25519-ключ с passphrase; неверная passphrase отвергнута локально | PASS |
| Аутентификация через ssh-agent (Unix socket) | PASS |
| PTY: TERM, размер, UTF-8 (кириллица, emoji), resize 132×43, Ctrl+C, exit status | PASS |
| exec: stdout+stderr, exit status 3 | PASS |
| SFTP: 64 MiB потоково, Unicode-имя, SHA-256 совпал, пиковый RSS +3.7 MiB; ошибки «нет файла» и «нет прав» | PASS |
| Local forward (listener → direct-tcpip), порт освобождён после остановки | PASS |
| Remote forward (tcpip-forward), слушатель исчез после cancel | PASS |
| Jump host: ключ target проверяется отдельно; ключ bastion для target отвергнут | PASS |
| Отказ в соединении — мгновенная ошибка; tarpit без баннера — таймаут 3.0 s | PASS |
| Keep-alive 1 s × 3 обнаружил «замороженный» сервер за 3.9 s; reconnect за 66 ms | PASS |
| 30 живых PTY-сессий: +1.5 MiB RSS ядра; connect+auth+pty ≈ 111 ms (localhost) | INFO |

Не проверено в Phase 0: Windows/macOS runtime, SOCKS (механизм тот же
direct-tcpip, SOCKS5-парсер будет нашим кодом — Phase 6), keyboard-interactive,
OpenSSH-сертификаты, rekey с проверкой неизменности ключа.
