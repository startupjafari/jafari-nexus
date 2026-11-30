# Ручные и полуавтоматические проверки реального приложения

WebDriver для WebKitGTK (`webkit2gtk-driver`) на машине разработки не установлен, а
Playwright не управляет WebView внутри Tauri. Поэтому реальное окно проверяется
инструментами из этого каталога (только Linux/X11, в WSLg — с `GDK_BACKEND=x11`).

| Скрипт | Что делает |
|---|---|
| `xdrive.py` | находит окно «Jafari Nexus», шлёт клавиатурный ввод через XTest, снимает окно в PNG. **Мышь в WSLg не работает** (указателем управляет Wayland-композитор) — сценарии строятся на клавиатуре, что заодно проверяет keyboard-first |
| `mem.sh` | RSS и PSS основного процесса и всех процессов WebKit |

Пример (Phase 1, замеры IPC):

```bash
JAFARI_NEXUS_HOME=/tmp/nx GDK_BACKEND=x11 ./target/release/jafari-nexus &
tests/manual/xdrive.py key 2 alt          # Alt+2 — «Диагностика»
tests/manual/xdrive.py key 'Tab*4'        # фокус на «Замерить» (задержка)
tests/manual/xdrive.py key Return
tests/manual/xdrive.py shot /tmp/diag.png
tests/manual/mem.sh
```

`JAFARI_NEXUS_HOME` изолирует базу и логи от рабочего профиля.
