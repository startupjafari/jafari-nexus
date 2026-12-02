# Ручные и полуавтоматические проверки реального приложения

WebDriver для WebKitGTK (`webkit2gtk-driver`) на машине разработки не установлен, а
Playwright не управляет WebView внутри Tauri. Поэтому реальное окно проверяется
инструментами из этого каталога (только Linux/X11, в WSLg — с `GDK_BACKEND=x11`).

То, что без настоящего рабочего стола не проверить (окна, меню, трей, уведомления,
системные диалоги на Windows, macOS и Linux), — в чек-листе
[DESKTOP_UX_CHECKLIST](../../docs/testing/DESKTOP_UX_CHECKLIST.md).

| Скрипт | Что делает |
|---|---|
| `xdrive.py` | находит окно «Jafari Terminal», шлёт клавиатурный ввод через XTest, снимает окно в PNG. **Мышь в WSLg не работает** (указателем управляет Wayland-композитор) — сценарии строятся на клавиатуре, что заодно проверяет keyboard-first |
| `mem.sh` | RSS и PSS основного процесса и всех процессов WebKit |

Пример (раздел «Серверы» и палитра команд на чистом профиле):

```bash
JAFARI_TERMINAL_HOME=/tmp/nx GDK_BACKEND=x11 ./target/release/jafari-terminal &
tests/manual/xdrive.py key 2 ctrl shift   # Ctrl+Shift+2 — раздел «Серверы»
tests/manual/xdrive.py shot /tmp/servers.png
tests/manual/xdrive.py key p ctrl shift   # Ctrl+Shift+P — палитра команд
tests/manual/xdrive.py type tunnel        # поиск по английскому ключевому слову
tests/manual/xdrive.py shot /tmp/palette.png
tests/manual/xdrive.py key Escape
tests/manual/mem.sh
```

`JAFARI_TERMINAL_HOME` изолирует базу и логи от рабочего профиля. Учтите:

- Jafari Terminal Desktop работает в одном экземпляре: если уже открыт рабочий Jafari Terminal (даже с другим
  `JAFARI_TERMINAL_HOME`), новый запуск только выведет вперёд его окно, и `xdrive.py` будет
  нажимать клавиши в нём. Закройте рабочий экземпляр перед прогоном.
- `xdrive.py` ищет окно с заголовком ровно «Jafari Terminal». Заголовок следует активной
  вкладке («‹вкладка› — Jafari Terminal»), поэтому скрипт находит главное окно, пока в нём нет
  вкладок (чистый профиль), и не находит окна «Настройки», «Диагностика» и дополнительные
  главные окна.
- Диагностика — отдельное окно: Справка → Диагностика… (на Linux — в меню «≡») или палитра
  → «Диагностика». Сочетания по умолчанию у неё нет; Alt+2 теперь — переход на вторую
  вкладку. Замеры IPC в этом окне есть только в сборке для разработчиков (`pnpm dev`), в
  `target/release` их нет.
