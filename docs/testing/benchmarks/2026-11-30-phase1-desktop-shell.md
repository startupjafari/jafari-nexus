# Benchmark: Phase 1 — оболочка Desktop (IPC, память, старт)

Методика — [TEST_STRATEGY §5](../TEST_STRATEGY.md#5-методика-performance-тестов).

## Условия

| Параметр | Значение |
|---|---|
| Дата | 2026-11-30 |
| ОС | Ubuntu 24.04.4 в WSL2 (ядро 6.18.58.1-microsoft-standard-WSL2), WSLg (Xwayland, `GDK_BACKEND=x11`) |
| CPU / RAM | Intel Core i5-12400, 4 vCPU / 11.7 GiB; фоновая нагрузка от других проектов, load average ≈ 1.8 |
| WebView | WebKitGTK 2.52.6 (webkit2gtk-4.1), GL — mesa (llvmpipe/d3d12 через WSLg) |
| Сборка | `pnpm tauri build --no-bundle`, release (`lto = "thin"`, strip), бинарь 11 MiB |
| Данные | новая БД (5 групп по умолчанию), каталог `JAFARI_TERMINAL_HOME` во временной папке |
| Инструменты | [`tests/manual/xdrive.py`](../../../tests/manual/xdrive.py) (ввод через XTest, снимки окна), [`tests/manual/mem.sh`](../../../tests/manual/mem.sh) (RSS/PSS всех процессов приложения) |

## IPC (экран «Диагностика», реальное окно WebKitGTK)

| Замер | Результат |
|---|---|
| 200 последовательных `ipc_ping` | среднее **0.44 ms**, p95 1 ms, макс 5 ms (`performance.now()` в WebKitGTK округлён до 1 ms, поэтому p50 = 0) |
| Channel: 64 MiB кадрами по 64 KiB с ack | **87.7 MiB/s**, 1024 кадра за 730 ms |
| Данные «в полёте» | максимум 1088 KiB при пороге 1024 KiB (порог + один кадр) — flow control удерживает память |

Вывод для ADR-0007: бинарные кадры через Channel с подтверждениями дают запас на
порядок выше потребностей терминала (Phase 0: shell выдаёт 15–18 MiB/s).

## Память в простое (через 15 s после запуска, экран «Подключения»)

| Процесс | RSS, MiB | PSS, MiB |
|---|---|---|
| `jafari-terminal` (Rust + GTK + WebKit UI-процесс) | 175.4 | 109.7 |
| `WebKitWebProcess` | 311.3 | 247.6 |
| `WebKitNetworkProcess` | 48.4 | 22.0 |
| **Итого** | 535.1 | **379.3** |

С `WEBKIT_DISABLE_COMPOSITING_MODE=1`: итого PSS **239.7 MiB** (WebProcess 108 MiB).

Разбор основного процесса (PSS по отображениям): `libLLVM` 30 MiB, `libwebkit2gtk` 13 MiB,
`libgallium` 8 MiB, `libjavascriptcoregtk` 6 MiB, `libgtk-3` 5 MiB — это стек WebKitGTK +
mesa в WSLg. Собственный бинарь Jafari Terminal — 8.4 MiB, куча — 11 MiB.

**Цель §6 спецификации (idle ≤ 100 MB) на WSLg не достигнута.** Основную память
занимает платформенный WebView и программный GL, а не код Jafari Terminal (ядро без UI в Phase 0 —
4.3 MiB). Это подтверждает риск R7. Действия: замер на «железном» Linux с GPU, Windows
(WebView2) и macOS (WKWebView) — в CI/ручном чек-листе; оценка отключения композитинга
как настройки — Phase 8. Цель не объявляется достигнутой.

## Старт

Время от запуска процесса до появления окна 1280×800 (Xwayland, повторный запуск,
файлы в page cache), 5 прогонов: **56–63 ms**. Время до первого интерактивного кадра
с данными не измерялось точно — это задача профилирования Phase 8.

## После 64 MiB через Channel

Итого PSS вырос до 419 MiB (WebProcess 291 MiB): память JS-кучи после прокачки
не возвращается сразу. Стоит повторить в длительном тесте Phase 8.
