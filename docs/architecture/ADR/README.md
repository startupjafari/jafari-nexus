# Architecture Decision Records

Каждое значимое архитектурное решение фиксируется отдельным ADR. ADR не
переписываются задним числом: если решение меняется, создаётся новый ADR со
статусом `Supersedes ADR-XXXX`, а старый получает статус `Superseded by ADR-YYYY`.

Статусы: `Proposed` → `Accepted` → (`Superseded` | `Deprecated`).
`Accepted with conditions` — принято, но с условием перепроверки на указанном этапе.

| ADR | Решение | Статус |
|---|---|---|
| [0001](0001-desktop-shell-tauri-2.md) | Desktop-оболочка: Tauri 2 (стабильная ветка 2.x) | Accepted |
| [0002](0002-ssh-library-russh.md) | SSH/SFTP: `russh` + `russh-sftp` | Accepted |
| [0003](0003-host-key-verification-policy.md) | Политика проверки SSH host keys | Accepted |
| [0004](0004-pty-backend.md) | PTY: `portable-pty` за собственным trait + обязательная процедура закрытия (пересмотрена в Phase 2: настоящий hangup) | Accepted |
| [0005](0005-storage-sqlite-rusqlite.md) | Хранилище: SQLite через `rusqlite` (bundled) | Accepted |
| [0006](0006-secrets-storage.md) | Секреты: OS keychain через `keyring-core` + зашифрованный fallback-vault | Accepted |
| [0007](0007-ipc-contract.md) | IPC: Tauri commands + Channels, типы через `ts-rs` | Accepted |
| [0008](0008-terminal-renderer-xterm.md) | Рендерер терминала: xterm.js 6 | Accepted |
| [0009](0009-crate-layout-and-process-model.md) | Раскладка crates и процессная модель | Accepted |
| [0010](0010-cli-desktop-interaction.md) | Взаимодействие CLI ↔ Desktop | Accepted (Phase 9) |
| [0011](0011-dependency-and-license-policy.md) | Политика зависимостей, лицензий и supply chain | Accepted |
| [0012](0012-frontend-toolchain.md) | Frontend-toolchain | Accepted |
| [0013](0013-mpl-transitive-exception.md) | Исключение MPL-2.0 для транзитивных зависимостей Tauri и `dirs` | Accepted |
| [0014](0014-productivity-safety-model.md) | Модель безопасности broadcast, snippets, логов сессий, истории и горячих клавиш | Accepted |
| [0015](0015-terminal-rendering-software-gl.md) | Отрисовка терминалов и композитинг WebView без GPU | Accepted |
| [0016](0016-release-update-portable.md) | Версии, сборки, обновления и Portable Mode | Accepted |
| [0017](0017-ui-studenthub-design-system.md) | Интерфейс на дизайн-системе StudentHub | Accepted |
| [0018](0018-desktop-shell-plugins.md) | Плагины Tauri для оболочки: window-state, single-instance, dialog (без прав `fs`), notification | Accepted |
| [0019](0019-integrated-title-bar.md) | Встроенный заголовок окна: вкладки в строке заголовка (по умолчанию), системный — настройкой | Accepted |
| [0020](0020-grid-home-kpi.md) | Сетка 4 px и токены размеров, вкладка «Домой», показатели сервера без агента в строке статуса, меню страницей на Windows | Accepted |

## Шаблон

```markdown
# ADR-NNNN: <решение одной фразой>

- Статус: Proposed | Accepted | Accepted with conditions | Superseded by ADR-XXXX
- Дата: YYYY-MM-DD
- Этап: Phase N

## Контекст
Какая проблема, какие ограничения, какие факты (версии, измерения).

## Решение
Что выбрано и в каких границах.

## Рассмотренные альтернативы
Что ещё рассматривали и почему отвергли.

## Последствия
Что становится проще, что сложнее, какие риски и как они контролируются.

## Проверка
Чем решение подтверждено (тест, прототип, измерение) и что нужно проверить позже.
```
