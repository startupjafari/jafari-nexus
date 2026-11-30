# ADR-0005: Хранилище — SQLite через `rusqlite` (bundled)

- Статус: Accepted
- Дата: 2026-11-30
- Этап: Phase 0

## Контекст

Профили, группы, теги, known hosts, workspaces, snippets, history, туннели и
настройки — небольшие объёмы, частые короткие запросы, один пользователь, два
процесса-клиента (Desktop и CLI). Спецификация допускает SQLx или rusqlite.

Версии (2026-11-30): `rusqlite` 0.43.0 (MIT), `sqlx` 0.9.1 (MIT OR Apache-2.0),
`rusqlite_migration` 2.9.0 (Apache-2.0), `refinery` 0.10.0 (MIT).

## Решение

- `rusqlite` с feature `bundled` (SQLite собирается из исходников, одна версия на
  всех ОС — в прототипе 3.54.1).
- Режим `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout` для конкурентного доступа
  Desktop + CLI.
- Миграции — `rusqlite_migration` (схема версионируется через `user_version`);
  перед миграцией — резервная копия файла БД.
- Доступ к БД — из выделенного потока/актора `jafari-storage` (или `spawn_blocking`),
  а не из async-задач напрямую.
- **Секреты в SQLite не хранятся** — только ссылки на записи keychain/vault (ADR-0006).

## Рассмотренные альтернативы

- **SQLx**: async-API поверх того же SQLite (внутри всё равно поток), compile-time
  проверка запросов требует БД при сборке или offline-кэша, больше зависимостей.
  Для нашего профиля нагрузки выгоды нет.
- **Файлы JSON/TOML**: нет транзакций, сложнее конкурентный доступ Desktop/CLI и миграции.

## Последствия

- Синхронный API rusqlite нужно аккуратно изолировать от Tokio-рантайма.
- Схема и миграции — часть Phase 1.

## Проверка

Прототип `sqlite.crud_bundled`: WAL, 1000 вставок в одной транзакции за 7.7 ms,
update, нарушение UNIQUE отклонено, delete; Unicode-данные — PASS.
