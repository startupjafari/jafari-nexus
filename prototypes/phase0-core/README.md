# Phase 0 prototype — проверка ключевых библиотек Core

**Одноразовый код, не продукт.** Не входит в будущий product workspace (у него свой
`[workspace]`). Задача — фактами, а не документацией библиотек, ответить: закрывают ли
`russh` + `russh-sftp`, `portable-pty`, `rusqlite` и `keyring-core` требования Jafari Terminal
на реальном OpenSSH. Выводы перенесены в ADR-0002…0006; после старта Phase 3 каталог
можно удалить (сценарии уже описаны в TEST_STRATEGY.md).

## Запуск

Нужны: Rust 1.89+ (проверено на 1.100.0), Docker, `ssh-keygen`, `ssh-agent`, Linux.

```bash
./run.sh                       # все проверки; exit 1, если есть FAIL
cargo build --release && JAFARI_TERMINAL_PTY_REPEAT=100 ./target/release/jafari-terminal-phase0-core-spike   # стресс закрытия PTY
cargo deny check advisories licenses sources
```

`run.sh` собирает образ `alpine:3.20` + OpenSSH, поднимает два контейнера на отдельной
сети — `bastion` (только `127.0.0.1:22220`) и `target` (доступен только через bastion),
генерирует одноразовые ключи (файл с passphrase и ключ только в ssh-agent), запускает
приватный ssh-agent и прототип. По выходу (`trap EXIT`) удаляет контейнеры, сеть, агента
и временный каталог. Порт меняется через `JAFARI_TERMINAL_PHASE0_PORT`. Пароль в Dockerfile —
фикстура для контейнера на localhost, удаляемого после прогона.

## Результаты финального прогона (2026-11-30)

Linux/WSL2 6.18, i5-12400 (4 vCPU), 11.7 GiB, rustc 1.100.0, OpenSSH 9.7 в контейнере.
Итог: **21 PASS / 0 FAIL / 3 INFO**, после прогона нет контейнеров, сетей, агентов и
процессов `sleep 1000`.

| Проверка | Итог | Детали |
|---|---|---|
| hostkey.unknown_rejected | PASS | отказ `Unknown server key`, отпечаток ssh-ed25519 доступен |
| hostkey.fingerprint_matches_openssh | PASS | строка `SHA256:…` совпадает с `ssh-keygen -lf` |
| hostkey.changed_rejected | PASS | несовпадающий ключ → отказ, вердикт `Changed`, а не `Unknown` |
| hostkey.pinned_accepted | PASS | `curve25519-sha256`, `ssh-ed25519`, `chacha20-poly1305`, `hmac-sha2-512-etm` |
| auth.password_ok | PASS | |
| auth.password_wrong_rejected | PASS | повтор с верным паролем на том же соединении успешен |
| auth.key_with_passphrase | PASS | зашифрованный ed25519 |
| auth.key_wrong_passphrase_rejected | PASS | расшифровка отклонена локально |
| auth.agent | PASS | подпись через ssh-agent (Unix socket) |
| shell.pty_unicode_resize | PASS | `TERM`, `stty size`, UTF-8 (кириллица, emoji), resize 132×43, Ctrl+C, exit status 0 |
| exec.exit_status | PASS | stdout + stderr, код 3 |
| sftp.stream_64MiB_unicode | PASS | 255 / 341 MiB/s up/down, SHA-256 совпал, пик RSS +3.7 MiB, Unicode-имя, ошибки «нет файла»/«нет прав» |
| fwd.local_direct_tcpip | PASS | listener → direct-tcpip → баннер `SSH-2.0-OpenSSH_9.7`; порт освобождён |
| fwd.remote_tcpip_forward | PASS | серверный порт → клиент; после cancel не слушает |
| jump.via_bastion | PASS | ключ target проверяется отдельно; ключ bastion для target → отказ; `hostname=jafari-terminal-target` |
| net.refused_fast | PASS | < 1 ms |
| net.handshake_timeout_tarpit | PASS | TCP без SSH-баннера → таймаут ровно 3.0 s |
| net.drop_detect_then_reconnect | PASS | `docker pause`: keep-alive 1 s × 3 → обрыв за 3.9 s; reconnect за 66 ms |
| scale.rss_per_session | INFO | baseline 8.8 MiB; +152 KiB (5), +424 KiB (10), +1524 KiB (30); ≈111 ms на connect+auth+pty |
| pty.local_bash_interactive | PASS | UTF-8, resize 100×30, Ctrl+C, 2.2 MiB вывода (15–18 MiB/s), exit, поток чтения завершён |
| pty.naive_close_pitfall | INFO | `drop(writer, master)`: фоновое задание живо, поток чтения заблокирован (shell в одних прогонах выходит по EOF, в других — нет) |
| pty.hangup_close_no_leftovers | PASS | повторяющийся SIGHUP → shell вышел за 10 ms, задание завершено, поток завершён; `kill()` для процесса с `trap '' HUP` |
| sqlite.crud_bundled | PASS | SQLite 3.54.1, WAL, 1000 вставок за 7.7 ms, UNIQUE, delete |
| keyring.secret_service | INFO | на WSL2 нет `org.freedesktop.secrets` → нужен fallback-vault |

Стресс `JAFARI_TERMINAL_PTY_REPEAT`: однократный SIGHUP — **29/30** (в отказе bash поймал сигнал,
но остался в `poll()`); повторяющийся каждые 250 ms — **100/100**.

`cargo deny check advisories licenses sources`: `advisories ok, licenses ok, sources ok`
(293 crate, база RustSec от 2026-11-29). `cargo clippy --release -- -D warnings`: без
предупреждений. Release-сборка с нуля: 1 мин 57 с, бинарь 11 MiB.

## Что исправлено по ходу (честная история)

1. Маркер `:pid` совпадал с эхом введённой команды → тест падал до проверки. Исправлено
   (маркер переводится в верхний регистр, в эхо его нет).
2. Проверка «unreachable timeout» на адресе `10.255.255.1` в этой сети получала мгновенный
   `Connection refused`, то есть таймаут не проверялся. Заменено на tarpit на localhost.
3. Host keys генерировались при сборке образа → у bastion и target был **одинаковый** ключ,
   и проверка jump host была слабее, чем выглядела. Теперь ключи генерируются при старте,
   добавлены проверки «ключи разные» и «ключ bastion для target отвергается».
4. Тест закрытия PTY выявил реальные особенности portable-pty (ADR-0004); процедура закрытия
   доработана до 100/100.

## Ограничения

- Только Linux; Windows (ConPTY, named-pipe agent, Credential Manager) и macOS (Keychain) не
  запускались — нет тулчейнов на этой машине, план — CI (TEST_STRATEGY §4).
- Сервер на localhost: числа пропускной способности и задержки не отражают реальную сеть.
- RSS — только Rust-процесс прототипа, без WebView/UI.
- Не проверялись: SOCKS5 (наш будущий код поверх direct-tcpip), keyboard-interactive,
  OpenSSH-сертификаты, rekey, работа с `ssh-rsa`-only серверами.
