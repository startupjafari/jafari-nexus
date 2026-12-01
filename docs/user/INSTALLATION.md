# Установка Jafari Nexus

Jafari Nexus — это два приложения из одного пакета: **Nexus Desktop** (`jafari-nexus`, окно)
и **Nexus CLI** (`jafari`, команда терминала). Аккаунт, интернет и облако не нужны.

> Сборки пока **не подписаны** (нет сертификатов разработчика). Windows SmartScreen и
> macOS Gatekeeper покажут предупреждение — ниже сказано, как его пройти. Проверяйте
> SHA-256 скачанного файла по списку из релиза.

## Системные требования

| ОС | Минимум | Что должно быть в системе |
|---|---|---|
| Linux x86_64 | Ubuntu 22.04 / Debian 12 / Fedora 39 или новее | WebKitGTK 4.1 (`libwebkit2gtk-4.1-0`), GTK 3 — пакеты `.deb`/`.rpm` подтянут их сами |
| Windows x86_64 | Windows 10 21H2, Windows 11 | Microsoft Edge WebView2 Runtime (в Windows 11 есть; установщик NSIS скачает его при отсутствии) |
| macOS | 11 Big Sur | — |

Проверено на сборочной машине: Linux (WSL2, Ubuntu 24.04). Windows и macOS собираются в
CI, но на реальных машинах ещё не проверялись — см. [RELEASE_CHECKLIST](../release/RELEASE_CHECKLIST.md).

## Linux

### Debian / Ubuntu (`.deb`)

```bash
sudo apt install ./"Jafari Nexus_0.1.0_amd64.deb"
jafari-nexus &          # или «Jafari Nexus» в меню приложений
jafari --version
```

Ставится в `/usr/bin/jafari-nexus`, `/usr/bin/jafari`, ярлык `/usr/share/applications`,
иконки `hicolor`.

### Fedora / RHEL / openSUSE (`.rpm`)

```bash
sudo dnf install ./"Jafari Nexus-0.1.0-1.x86_64.rpm"
```

### AppImage (без установки)

```bash
chmod +x Jafari_Nexus_0.1.0_amd64.AppImage
./Jafari_Nexus_0.1.0_amd64.AppImage
```

CLI внутри AppImage не выносится в `PATH`; для CLI используйте пакет или Portable-архив.

## Windows

- **Установщик `.exe` (NSIS)** — ставит для текущего пользователя, без прав администратора,
  по умолчанию в `%LOCALAPPDATA%\Jafari Nexus\` (каталог можно выбрать). При предупреждении SmartScreen: «Подробнее» →
  «Выполнить в любом случае».
- **`.msi`** — для развёртывания администратором (групповые политики, Intune).
- CLI: `jafari.exe` в каталоге установки (рядом с `jafari-nexus.exe`). Добавьте этот каталог в `PATH`,
  чтобы вызывать `jafari` из любого терминала.

## macOS

Откройте `.dmg` и перетащите **Jafari Nexus** в «Программы». Первый запуск неподписанной
сборки: правый клик по приложению → «Открыть» → «Открыть». CLI лежит внутри пакета:

```bash
sudo ln -s "/Applications/Jafari Nexus.app/Contents/MacOS/jafari" /usr/local/bin/jafari
```

## Portable Mode

Для флешки или чужого компьютера: положите рядом с исполняемым файлом пустой файл
`nexus-portable`. Тогда **все** данные (база, vault, журналы, данные WebView) хранятся в
каталоге `nexus-data` рядом с программой, а системное хранилище паролей (keychain) не
используется — пароли сохраняются только в vault с мастер-паролем.

```text
JafariNexus/
├── jafari-nexus(.exe)
├── jafari(.exe)
├── nexus-portable          ← маркер (может быть пустым)
└── nexus-data/             ← создаётся при первом запуске
```

На Linux так же работает AppImage: `nexus-portable` кладётся рядом с файлом `.AppImage`…
но CLI из AppImage недоступен, поэтому для полного Portable на Linux распакуйте `.deb`
(`dpkg-deb -x`) и возьмите оба бинаря из `usr/bin`.

## Где лежат данные

| ОС | База и vault | Журналы приложения |
|---|---|---|
| Linux | `~/.local/share/jafarinexus/` | `~/.cache/jafarinexus/logs/` |
| Windows | `%LOCALAPPDATA%\Jafari\Jafari Nexus\data\` | `%LOCALAPPDATA%\Jafari\Jafari Nexus\cache\logs\` |
| macOS | `~/Library/Application Support/dev.Jafari.Jafari-Nexus/` | `~/Library/Caches/dev.Jafari.Jafari-Nexus/logs/` |
| Portable | `nexus-data/data/` | `nexus-data/logs/` |

Кроме того, WebView хранит своё (кэш, мелкие настройки интерфейса) в каталоге по
идентификатору приложения: `~/.local/share/dev.jafari.nexus` и `~/.cache/dev.jafari.nexus`
(Linux), `%LOCALAPPDATA%\dev.jafari.nexus` (Windows), `~/Library/WebKit/dev.jafari.nexus`
(macOS). Секретов там нет. В Portable Mode — `nexus-data/webview`.

Размер, положение и развёрнутость окна (главного, «Настроек» и «Диагностики») хранятся в
`window-state.json` рядом с базой (в Portable Mode — `nexus-data/data/window-state.json`).
Удалите файл, чтобы окна открылись в размере по умолчанию.

Переменная `JAFARI_NEXUS_HOME=<каталог>` переносит всё в указанный каталог (для тестов и
нескольких независимых профилей). Каталоги создаются с правами только для владельца.
Одновременно работает только один экземпляр Nexus Desktop: пока он запущен, запуск с другим
`JAFARI_NEXUS_HOME` (или Portable-копии) лишь выводит вперёд уже открытое окно.

## Обновление

Установите пакет новой версии поверх старой (`apt install ./новый.deb`, новый `.exe`/`.msi`,
замена приложения в «Программах»). Данные не затрагиваются. При первом запуске новая версия
обновляет схему базы и перед этим сохраняет копию `nexus.sqlite.v<N>.bak`. Приложение
**само в сеть не ходит** и об обновлениях не сообщает — следите за релизами.

Откат на старую версию после обновления схемы не поддерживается: старая программа
откажется открывать новую базу (данные не портятся). Для отката верните копию
`nexus.sqlite.v<N>.bak` на место `nexus.sqlite`.

## Удаление

| Способ установки | Удалить программу |
|---|---|
| `.deb` | `sudo apt remove jafari-nexus` |
| `.rpm` | `sudo dnf remove jafari-nexus` |
| Windows | «Параметры → Приложения → Jafari Nexus → Удалить» |
| macOS | удалить «Jafari Nexus» из «Программ» |
| Portable / AppImage | удалить папку / файл |

Удаление программы **не трогает ваши данные** (профили, known hosts, vault, логи). Чтобы
стереть и их, удалите каталоги из таблицы «Где лежат данные», а сохранённые пароли — в
системном хранилище (записи службы `dev.jafari.nexus` в Seahorse / «Диспетчере учётных данных
Windows» / «Связке ключей») или из Nexus Desktop до удаления (профиль → «Забыть пароль»).
