# ADR-0018: Плагины Tauri для десктопной оболочки (окно, один экземпляр, диалоги, уведомления)

- Статус: Accepted
- Дата: 2026-12-01
- Этап: UX-доработка десктопа, Phase 1 («гигиена окна»), ветка `ux/desktop-shell`

## Контекст

Desktop вёл себя как веб-страница в окне: размер и положение окна не запоминались,
второй запуск открывал второе окно с той же базой, пути к файлам (импорт/экспорт
сниппетов, known_hosts, ключ SSH, папка для отчёта и копии лога) вводились только
текстом, а о событиях в фоне (закончился перенос, упал туннель) было не узнать, не
глядя в окно. Для каждого пункта у Tauri 2 есть официальный плагин из
`tauri-apps/plugins-workspace`; писать своё на `rfd`/`notify-rust`/D-Bus — дублировать
их без выигрыша.

ADR-0001 запрещает WebView прямой доступ к ОС (плагины `shell`, `fs`, `http` не
подключаются): всё, что трогает файлы, — только командами Core. ADR-0011 разрешает
только пермиссивные лицензии и требует обоснования каждой новой зависимости.

Факты на 2026-12-01 (crates.io / npm, `Cargo.lock`):

| Crate | Версия | Лицензия | MSRV | Что тянет |
|---|---|---|---|---|
| `tauri-plugin-window-state` | 2.4.1 | Apache-2.0 OR MIT | 1.77.2 | — |
| `tauri-plugin-single-instance` | 2.4.5 | Apache-2.0 OR MIT | 1.77.2 | на Linux — D-Bus (`zbus` 5) |
| `tauri-plugin-dialog` | 2.9.0 | Apache-2.0 OR MIT | **1.94** | `rfd` 0.18.0 (MIT), `tauri-plugin-fs` 2.8.0 |
| `tauri-plugin-fs` (транзитивно) | 2.8.0 | Apache-2.0 OR MIT | 1.94 | — |
| `tauri-plugin-notification` | 2.4.0 | Apache-2.0 OR MIT | 1.77.2 | `notify-rust` 4.19.0 (MIT OR Apache-2.0) |

`tauri-plugin-dialog` 2.9.0, по CHANGELOG крейта, обновил `rfd` до 0.18 (`gtk` 0.19)
ради совместимости с Tauri 2.13 и одновременно поднял MSRV до 1.94.

## Решение

1. **Подключаются четыре плагина** в `apps/desktop/src-tauri/src/lib.rs` (`run()`), в
   таком порядке: `single-instance` первым (второй запуск только поднимает и
   фокусирует существующее окно), затем `window-state` (размер, положение, maximized),
   `dialog` (нативные окна выбора файла/папки и сообщений), `notification` (системные
   уведомления).

2. **Версии.** В `Cargo.toml` десктопа: `tauri-plugin-window-state = "2.4"`,
   `tauri-plugin-single-instance = "2.4"`, `tauri-plugin-dialog = "2.9"`,
   `tauri-plugin-notification = "~2.4"` (минорная версия держится равной npm-пакету
   `@tauri-apps/plugin-notification` 2.4.0 — Tauri CLI сверяет major.minor крейта и
   npm-пакета плагина). Точные версии зафиксированы в `Cargo.lock`.

3. **Права (capabilities/default.json, окно `main`):**
   `dialog:allow-open`, `dialog:allow-save`, `dialog:allow-message`,
   `notification:default`, а для поведения окна — `core:window:allow-destroy` и
   `core:window:allow-set-title`. Устаревшие в 2.9.0 псевдонимы `dialog:allow-ask` и
   `dialog:allow-confirm` не выдаются: `ask`/`confirm` во фронтенде — обёртки над
   `plugin:dialog|message` (см. `src/ipc/dialog.ts`). `window-state` и
   `single-instance` работают со стороны Rust, их JS-команды не разрешаются.

4. **`tauri-plugin-fs` — только как внутренняя зависимость `dialog`.** Плагин `fs` не
   регистрируется и **ни одного права `fs:*` не выдаётся**. Диалог возвращает WebView
   только строку пути, выбранную пользователем; читает и пишет файл всегда Core своими
   командами (`snippets_import`, `known_hosts_import`, `session_log_export`, …) с
   собственными проверками. Это согласуется с ADR-0001. Команды `open`/`save` плагина
   добавляют выбранный путь в scope Tauri, но scope `fs` без зарегистрированного плагина
   отсутствует (`try_fs_scope()` → `None`), а asset protocol в `tauri.conf.json`
   выключен — расширение scope ни на что не влияет.

5. **Фронтенд вызывает диалог через `invoke`, без npm-пакета.**
   `@tauri-apps/plugin-dialog` 2.9.0 (единственная версия, совместимая по минорной
   версии с крейтом 2.9) опубликован 2026-11-30 22:54 UTC; политика pnpm
   `minimumReleaseAge` (24 ч по умолчанию) его отклоняет, и обходить её мы не стали.
   Плагину нужен только тонкий слой: `apps/desktop/src/ipc/dialog.ts` (единственное
   место, где вызываются `plugin:dialog|*`) с функциями `openFile`, `openDirectory`,
   `saveFile`, `ask`, `confirm`, `message`. Формат вызова взят из исходников крейта
   (`src/commands.rs`, `src/models.rs`, `api-iife.js`) и закреплён тестом
   `ipc/dialog.test.ts`:
   - `plugin:dialog|open` `{ options: { title?, defaultPath?, filters?, multiple, directory, canCreateDirectories? } }` → путь или `null`;
   - `plugin:dialog|save` `{ options: { title?, defaultPath?, filters?, canCreateDirectories? } }` → путь или `null`;
   - `plugin:dialog|message` `{ message, title?, kind?, buttons? }` → `"Yes" | "No" | "Ok" | "Cancel"` или текст своей кнопки; `ask`/`confirm` — обёртки над `message` (`"YesNo"`, `"OkCancel"`, `{ OkCancelCustom: [ok, cancel] }`).

   Переход на npm-пакет возможен, когда версия пакета старше 24 ч и совпадает с
   крейтом по major.minor: тогда `ipc/dialog.ts` переписывается на его функции, API для
   экранов не меняется.

6. **MSRV.** `tauri-plugin-dialog` 2.9 и `tauri-plugin-fs` 2.8 требуют Rust 1.94, поэтому
   `rust-version` крейта десктопа поднят до **1.94**. MSRV остального workspace (Core,
   CLI) остаётся 1.89; toolchain в `rust-toolchain.toml` закреплён на 1.100.

7. **Лицензии.** Все пять крейтов — `Apache-2.0 OR MIT`, новые транзитивные
   зависимости — `rfd` (MIT) и `notify-rust` (MIT OR Apache-2.0): всё входит в
   `[licenses].allow` корневого `deny.toml` (ADR-0011), новых исключений не нужно.
   npm: `@tauri-apps/plugin-notification` — MIT OR Apache-2.0.

8. **Контекстные меню и строка меню** делаются на встроенном Menu API ядра Tauri
   (`tauri::menu` / `@tauri-apps/api/menu`, права `core:menu:*`) — отдельный плагин не
   нужен и не добавляется.

## Рассмотренные альтернативы

- **Свои команды Core поверх `rfd`/`notify-rust`.** То же самое, что плагины, но свой
  код, свои тесты на трёх ОС и свои обновления под новые `gtk`/WebView. Отвергнуто.
- **Только текстовые поля для путей (как было).** Неудобно и источник ошибок в путях;
  поле оставлено для тех, кто вставляет путь, рядом добавлена кнопка «Выбрать…».
- **Плагин `fs` с узким scope вместо команд Core.** Противоречит ADR-0001: проверки
  (не перезаписывать, валидировать импорт целиком, не читать секреты) живут в Core.
- **`@tauri-apps/plugin-dialog` 2.8.x из npm.** Минорная версия не совпадает с крейтом
  2.9 — Tauri CLI сообщает о несовпадении версий плагина.
- **Обход `minimumReleaseAge` для 2.9.0.** Политика защищает от скомпрометированных
  свежих релизов (supply chain, ADR-0011); ради тонкой обёртки её не нарушаем.
- **`tauri-plugin-dialog` 2.8.x вместо 2.9 (MSRV 1.90).** Остаётся на `rfd` 0.17 со старым
  `gtk`, а 2.9.0 выпущен именно для Tauri 2.13; держаться за старую ветку ради MSRV
  десктопа не стоит — toolchain всё равно 1.100.

## Последствия

- Нативные окна выбора: сниппеты (импорт — открыть файл, экспорт — сохранить файл, фильтр
  JSON), known_hosts (по умолчанию `~/.ssh/known_hosts`), ключ SSH (по умолчанию
  `~/.ssh`), папка для отчёта диагностики и для копии лога. Текстовое поле осталось.
  Выбор файла только заполняет поле; само действие (особенно импорт known_hosts, который
  добавляет доверенные ключи) — отдельной кнопкой.
- Кнопку подтверждения окна открытия переименовать нельзя: в 2.9.0 у `open` нет такого
  параметра. Заголовок окна и фильтры задаются.
- Нативное окно сохранения само спрашивает «заменить существующий файл?», а Core
  существующий файл не перезаписывает — после такого подтверждения экспорт вернёт
  ошибку; подсказка у поля это объясняет.
- Плагин `dialog` внедряет в WebView скрипт, подменяющий `window.alert` и
  `window.confirm` на асинхронные нативные окна (`confirm` возвращает Promise, то есть
  всегда «истину» в синхронном коде). В приложении они не используются и использоваться
  не должны: подтверждения — через свои диалоги или `ipc/dialog.ts`.
- `window-state` по умолчанию пишет `.window-state.json` в `app_config_dir()` ОС. В
  Portable Mode (ADR-0016, T23) файл нужно направить в `nexus-data/` (абсолютный путь в
  `Builder::with_filename`); плагин при сохранении всё равно создаёт пустой
  `app_config_dir()` — это известное отступление, проверяется на этапе Portable.
- `single-instance` фокусирует уже открытое окно; аргументы второго запуска
  (`--workspace <id>`, ADR-0010) сейчас не передаются — CLI при запущенном Desktop и так
  ходит через канал управления, но обработчик можно расширить. Две копии с разными
  каталогами данных (установленная и portable) одновременно больше не запускаются.
- Повышение MSRV касается только десктопа; Core и CLI собираются прежним минимумом.

## Проверка

- Исходники крейтов из `~/.cargo/registry`: `tauri-plugin-dialog-2.9.0/src/{commands,lib,models,desktop}.rs`,
  `api-iife.js`, `init-iife.js`, `permissions/{ask,confirm,default}.toml`;
  `tauri-plugin-fs-2.8.0/src/{file_path,lib}.rs`; `tauri-plugin-window-state-2.4.1/src/lib.rs`.
- `ipc/dialog.test.ts` — имена команд и полезная нагрузка всех шести функций, отмена →
  `null`, отказ в правах → `IpcError`; тесты экранов (`Snippets`, `Diagnostics`,
  `LogsSection`, `KnownHostsPanel`, `ProfileDialog`) проверяют параметры окна и то, что
  выбранный путь уходит в команду Core.
- `cargo deny check licenses` — `licenses ok`; `node scripts/check-js-licenses.mjs` — ok.
- Нативные окна на Windows/macOS/Linux в CI не проверяются — до релиза нужен ручной прогон
  на каждой ОС (выбор файла/папки, отмена, фильтр JSON, стартовая папка).
