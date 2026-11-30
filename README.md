# Jafari Nexus

**Infrastructure Management Platform** — локальная платформа для терминалов, SSH, SFTP,
SSH-туннелей и workspaces. Desktop (Tauri 2 + React) и CLI на одном Rust Core.
Local-first: без аккаунтов, облака и ИИ.

> **Статус: Phase 2 — Local Terminal.** Локальные терминалы (PTY + xterm.js) поверх
> Rust Core (`jafari-core`, `jafari-storage`, `jafari-pty`), Tauri 2 + React, SQLite, типизированный IPC, CI.
> Разработка идёт по этапам из спецификации.

## Быстрый старт

```bash
source ~/.nvm/nvm.sh && nvm use   # Node 24
pnpm install
pnpm dev                          # Nexus Desktop в режиме разработки
cargo test --workspace && pnpm -r test
```

Требования к окружению — [TOOLCHAIN](docs/development/TOOLCHAIN.md).

## Документация

- [Спецификация](JAFARI_NEXUS_SPEC_AND_CLAUDE_PROMPTS.md)
- [Архитектурный обзор](docs/architecture/OVERVIEW.md) и [ADR](docs/architecture/ADR/README.md)
- [Toolchain](docs/development/TOOLCHAIN.md)
- [Threat model](docs/security/THREAT_MODEL.md)
- [Test strategy](docs/testing/TEST_STRATEGY.md)
- [Прототип Phase 0](prototypes/phase0-core/README.md)
- [Бенчмарки](docs/testing/benchmarks/)

## Лицензия

Лицензия пока не выбрана. До её выбора все права защищены: код открыт для просмотра,
но не для использования, копирования или распространения.
