# ADR-0012: Frontend-toolchain

- Статус: Accepted
- Дата: 2026-11-30
- Этап: Phase 0

## Контекст

Стек по спецификации: React + TypeScript + Tailwind CSS + Zustand + собственная
дизайн-система; тесты — Vitest и Playwright. Версии npm на 2026-11-30 и их
требования к Node:

| Пакет | Версия | Требование к Node |
|---|---|---|
| react | 19.3.1 | — |
| vite | 8.4.0 | `^20.19.0 \|\| >=22.12.0` |
| @vitejs/plugin-react | 6.3.0 | `^20.19.0 \|\| >=22.12.0` |
| tailwindcss | 4.3.5 | — |
| zustand | 5.1.0 | — |
| vitest | 5.1.2 | `^22.12.0 \|\| ^24.0.0 \|\| >=26.0.0` |
| @playwright/test | 1.65.1 | `>=20` |
| eslint | 10.16.0 | `^20.19.0 \|\| ^22.13.0 \|\| >=24` |
| typescript-eslint | 8.74.0 | peer `typescript >=4.8.4 <6.1.0` |
| typescript | 7.0.2 (latest), 6.0.3 (последняя 6.x) | — |
| @tauri-apps/api, @tauri-apps/cli | 2.13.0 | — |

## Решение

- **Node 24 LTS** (на машине через nvm: 24.21.0). Системный Node по умолчанию
  (20.20.2) не подходит для Vitest 5 → в Phase 1 добавляется `.nvmrc` и проверка
  версии в скриптах.
- **pnpm workspaces** (`apps/desktop`, `packages/*`).
- **TypeScript 6.0.x** (пин): TS 7 не поддерживается актуальным typescript-eslint
  (peer `<6.1.0`). Переход на TS 7 — когда typescript-eslint его поддержит.
- React 19, Vite 8, Tailwind 4 (CSS-first конфигурация; токены дизайн-системы в
  `packages/design-system`), Zustand 5, Vitest 5 + Testing Library, Playwright 1.65,
  ESLint 10 + typescript-eslint.
- Примитивы доступности (диалоги, меню, поповеры) — кандидат Radix UI (MIT);
  решение в Phase 1 по замеру размера бандла. Тяжёлые UI-фреймворки не используются.

## Последствия

- Разработчикам нужен Node 24 (nvm/fnm/volta) — фиксируется в TOOLCHAIN.md.
- Playwright не управляет WebView внутри Tauri на Linux/macOS напрямую → стратегия
  UI-тестов описана в TEST_STRATEGY.md.
