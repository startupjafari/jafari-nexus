# Test Strategy — Jafari Terminal

- Версия: 0.1 (Phase 0, 2026-11-30)

## 1. Принципы

1. Тест подтверждает реальное поведение: SSH проверяется против настоящего OpenSSH,
   PTY — против настоящего shell, а не моков.
2. «Тест прошёл» говорим только после фактического запуска; если запуск невозможен —
   фиксируем причину и команду (правило 15–16 спецификации).
3. Каждая функция этапа получает автоматические тесты; ручные проверки допускаются только
   там, где автоматизация невозможна, и оформляются пошаговым чек-листом.
4. Никаких production-учётных данных: только одноразовые фикстуры.
5. Тесты жизненного цикла (закрытие, reconnect, отмена) **повторяются многократно**:
   Phase 0 показал, что однократный прогон пропускает гонки (закрытие PTY: 29/30 при
   одном SIGHUP — дефект виден только в серии).
6. Ожидание — через дедлайны и условия, а не фиксированные `sleep`.

## 2. Уровни тестирования

| Уровень | Инструменты | Что покрывает | Где запускается |
|---|---|---|---|
| Unit (Rust) | `cargo test` (по возможности `cargo nextest`), `proptest` для парсеров и санитайзеров | логика crates без внешних систем | все ОС в CI |
| Integration (Rust) | реальный OpenSSH в Docker; in-process сервер `russh::server` там, где Docker недоступен | SSH/SFTP/туннели/host keys/reconnect | Linux CI (Docker); Windows/macOS — in-process сервер |
| Unit/component (UI) | Vitest 5 + Testing Library; IPC мокается через `@tauri-apps/api/mocks` (`mockIPC`) | компоненты, сторы Zustand, обработка ошибок | все ОС |
| UI E2E (быстрые) | Playwright против Vite dev-сервера с замоканным IPC; движки Chromium и WebKit | сценарии UI, горячие клавиши, Command Palette | Linux CI |
| App E2E (реальные) | WebDriver через `tauri-driver` (Linux — WebKitWebDriver, Windows — msedgedriver) | приложение целиком: окно, IPC, реальный Core | Linux и Windows CI; **macOS — ручной чек-лист** (нет WebDriver для WKWebView) |
| Контракт IPC | сверка сгенерированных `ts-rs` типов (`git diff --exit-code`), список команд vs TS-обёртки | дрейф Rust ↔ TS | CI |
| Производительность | собственные стенды + `criterion` для микро-бенчмарков | §6 спецификации | ручной запуск по методике, результаты в `docs/testing/benchmarks/` |
| Безопасность | сценарии THREAT_MODEL, canary-секреты, fuzz (`cargo-fuzz`) для собственных парсеров, `cargo deny` | §4 THREAT_MODEL | CI + Phase 8 |
| Утечки ресурсов | стресс закрытия/переподключения ×N; подсчёт процессов, fd, потоков, слушающих портов до/после | Phase 2, 4, 6, 8 | Linux CI; Windows — отдельный сценарий |

## 3. Тестовые стенды

### 3.1 OpenSSH в Docker (готов в Phase 0)

`prototypes/phase0-core/docker` + `run.sh` — основа будущих `tests/fixtures`:

- два контейнера на изолированной сети: `bastion` (опубликован только на `127.0.0.1`)
  и `target` (доступен только через bastion);
- **host keys генерируются при старте контейнера** — у bastion и target разные ключи
  (в первой версии фикстуры ключи «запекались» в образ и совпадали, что ослабляло тест jump host);
- одноразовые клиентские ключи: файл с passphrase и ключ только в ssh-agent;
- сбои сети: `docker pause` (сервер «замерзает»), tarpit-listener (TCP без SSH-баннера),
  закрытый порт;
- всё удаляется по `trap EXIT`; после прогона проверяется отсутствие контейнеров, сети,
  агента и процессов.

Планируемые расширения: сервер только со слабыми алгоритмами (T24), смена host key
между подключениями, медленный канал (`tc netem`), ограниченные права на SFTP, второй
сервер с другим набором алгоритмов, keyboard-interactive.

### 3.2 Windows и macOS

GitHub-раннеры macOS не дают Docker, Windows — только Windows-контейнеры. Поэтому
кроссплатформенные SSH-тесты запускаются против in-process сервера `russh::server`
(тот же crate, Apache-2.0), а полный набор против OpenSSH — на Linux. PTY-тесты
(PowerShell, CMD, bash, zsh) — на соответствующих раннерах.

## 4. CI-матрица (вводится в Phase 1)

| Job | ubuntu-24.04 | windows-latest | macos-latest |
|---|---|---|---|
| `cargo fmt --check`, `clippy -D warnings` | ✔ | ✔ | ✔ |
| `cargo test` | ✔ | ✔ | ✔ |
| `cargo deny check` (+ еженедельно по расписанию) | ✔ | — | — |
| `pnpm lint`, `typecheck`, `vitest` | ✔ | ✔ | ✔ |
| Playwright (mock IPC) | ✔ | — | — |
| Интеграция SSH (Docker OpenSSH) | ✔ | — | — |
| Интеграция SSH (in-process сервер) | ✔ | ✔ | ✔ |
| `tauri build` (debug на PR, release по расписанию) | ✔ | ✔ | ✔ |
| App E2E (`tauri-driver`) | ✔ (с Phase 2) | ✔ (с Phase 2) | ручной чек-лист |

Требование: репозиторий на платформе с CI (открытый вопрос — хостинг).

## 5. Методика performance-тестов

Каждый замер фиксирует (§6 спецификации): ОС и версию, CPU, RAM, сборку (commit, профиль),
число сессий, вид нагрузки, размер scrollback, параметры SFTP, **среднее и пиковое**
потребление RAM/CPU, длительность, сырые данные. Без воспроизводимого теста цель не
считается достигнутой.

- RAM: RSS и пик (`/proc/<pid>/status` VmRSS/VmHWM на Linux; `Get-Process`
  WorkingSet/PeakWorkingSet на Windows; `ps`/`footprint` на macOS) — **для всех процессов
  приложения, включая процессы WebView**.
- CPU: среднее и пик за окно наблюдения; idle — 10 минут без ввода.
- Cold start: от запуска процесса до первого кадра с интерактивным UI.
- Сценарии: idle; 1/5/10/30 сессий (стресс 30–50); интенсивный вывод (`yes`, `seq`, `cat`
  большого файла); SFTP 1 ГиБ; длительная работа 8 ч (Phase 8).
- Порядок: измерить → оптимизировать → повторить тот же стенд.

### Базовые данные Phase 0 (только Core, без UI — не путать с целями §6)

Linux/WSL2, i5-12400 (4 vCPU), 11.7 GiB, release-сборка прототипа, сервер — Docker на
localhost:

| Метрика | Значение |
|---|---|
| RSS процесса прототипа на старте | 4.3 MiB |
| +N живых SSH-сессий с PTY-shell | 1: +0 KiB, 5: +152 KiB, 10: +424 KiB, 30: +1524 KiB |
| connect + kex + auth + PTY | ≈ 111 ms на сессию |
| SFTP 64 MiB (потоково) | upload 255 MiB/s, download 341 MiB/s, пиковый RSS +3.7 MiB |
| Локальный PTY, 2.2 MiB вывода `seq` | 15–18 MiB/s (ограничено shell/PTY) |
| Обнаружение «замёрзшего» сервера | 3.9 s при keep-alive 1 s × 3 |

Эти числа показывают, что SSH-ядро не будет узким местом по памяти; основной вклад в RAM
даст WebView и xterm.js-буферы — их измеряем с Phase 1/2.

## 6. Матрица тестов по этапам

| Этап | Обязательные автотесты | Ручные проверки |
|---|---|---|
| 1 Foundation | сборка; запуск окна; SQLite CRUD + миграции; IPC round-trip и throughput Channel; ошибки и коды; redaction в логах; lint/typecheck; frontend unit | запуск собранного приложения на 3 ОС |
| 2 Local Terminal | shell discovery; ввод/вывод; UTF-8/emoji/CJK; resize; Ctrl+C; большой вывод без роста RAM (flow control); **закрытие ×100 без оставшихся процессов/потоков** (bash, zsh, PowerShell, CMD); escape-корпус (OSC 52/8) | копирование/вставка, IME, шрифты на 3 ОС |
| 3 SSH | все сценарии прототипа на продуктовом коде + rekey, keyboard-interactive, слабые алгоритмы, смена ключа между подключениями, импорт known_hosts, keychain/vault, Windows agent | диалог host key на 3 ОС |
| 4 Multi-session | 1/5/10/30 сессий: независимость потоков, перемещение вкладок, split, restore после перезапуска, утечки | DnD вкладок, хоткеи |
| 5 SFTP | малые/большие файлы, параллельные передачи, обрыв, отмена, retry, конфликты имён, нет прав, Unicode, traversal/symlinks (property-тесты) | DnD из ОС |
| 6 Tunnels | доступ через local/remote/SOCKS; занятый порт; неверная конфигурация; обрыв SSH; stop/restart; нет оставшихся слушающих портов | — |
| 7 Productivity | палитра команд реально выполняет действия; broadcast выключен по умолчанию и только в выбранные сессии; опасные snippets требуют подтверждения; логи без секретов и с лимитом | — |
| 8 Hardening | стресс, флуд, сетевые сбои, повторные подключения, очистка ресурсов, canary-секреты, бенчмарки §5 — **реализовано**: `ssh_churn`, `ssh_flood`, `secrets_canary`, `sftp_bench`, IPC hostile-args, `tests/performance/bench-window.sh`, `soak.sh` | бенчмарк окна на каждой ОС |
| 9 CLI | все команды; неверные аргументы; отсутствующие профили; ошибки подключения; exit codes; пароль не в argv — **реализовано**: `apps/cli` unit + `tests/cli.rs`, `control_channel.rs`, `tests/manual/cli_pty.py` (PTY) | на 3 ОС |
| 10 Release | `paths::resolution_order`, portable-тесты ядра, миграция с копией, `version.mjs` | [RELEASE_CHECKLIST](../release/RELEASE_CHECKLIST.md) на 3 ОС |

## 7. Отчёт по этапу

В конце каждого этапа: какие команды запускались, фактический вывод (PASS/FAIL по
наборам), что не запускалось и почему, известные ограничения. Этап не закрывается при
проваленных обязательных тестах (Definition of Done, §11 спецификации).
