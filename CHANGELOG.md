# Changelog

Формат — [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/), версии — SemVer
(одна версия на Desktop, CLI и Core; ADR-0016).

## [Unreleased] — 0.1.0 (не опубликована)

Первая полная сборка по спецификации (Phases 0–10).

### Добавлено
- **Core** (Rust): SQLite с миграциями и резервной копией перед ними, типизированный IPC,
  события, журналирование без секретов (Phase 1).
- **Локальные терминалы**: PTY, обнаружение shell, UTF-8/ANSI, ограниченный scrollback,
  надёжное закрытие процессов (Phase 2).
- **SSH**: обязательная проверка ключей хостов, пароль/ключ/agent, jump host, keep-alive,
  автопереподключение; keychain или vault для паролей (Phase 3).
- **Вкладки, split, группы, избранное, workspaces** с восстановлением (Phase 4).
- **SFTP**: двухпанельный менеджер, очередь, прогресс, отмена, повтор, конфликты (Phase 5).
- **SSH-туннели**: local, remote, SOCKS5; профили, автозапуск (Phase 6).
- **Палитра команд, snippets, broadcast, поиск, журналы сессий, история, горячие клавиши**
  (Phase 7).
- **Диагностика подключения** (DNS → TCP → SSH → ключ хоста → методы входа) и **отчёт
  диагностики** без секретов с маскированием хостов (Phase 8).
- Настройка «Отрисовка терминала»: Авто / WebGL / DOM (Phase 8).
- **Nexus CLI** `jafari`: `list`, `connect`, `diagnose`, `sessions`, `workspace list|open`,
  `tunnel list|start|stop`, стабильные коды выхода; локальный канал CLI ↔ Desktop
  (Phase 9).
- **Portable Mode** (файл `nexus-portable`), инсталляторы deb/rpm/AppImage, NSIS/MSI,
  app/dmg, единая версия, workflow сборки релиза (Phase 10).

### Изменено (Phase 8)
- Без GPU (WSL, VM) Desktop выключает композитинг WebKitGTK и рисует терминалы через DOM:
  простой 380 → 250 MiB, 30 SSH-сессий 769 → 327 MiB, CPU с сессиями 6–8 % → 1 %.
- WebGL-контекст скрытой вкладки освобождается.
- Сообщения об ошибках ограничены 512 символами; ошибки Tauri не цитируют аргументы.

### Безопасность
- Аудит IPC, секретов, путей, command injection, логов и зависимостей —
  [SECURITY_AUDIT](docs/security/SECURITY_AUDIT.md).

### Известные ограничения
- Windows и macOS собираются в CI, но не проверены на реальных машинах; сборки не подписаны.
- Idle RAM на WSLg 250 MiB (ориентир спецификации — 100 MB) — вклад WebKitGTK.
- Встроенного автообновления нет (ADR-0016); лицензия не выбрана.
