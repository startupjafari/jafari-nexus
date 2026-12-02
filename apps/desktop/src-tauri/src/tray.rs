//! Background mode for tunnels (ADR-0018, «Трей и фоновый режим»). With the
//! `runInBackground` setting on, a tray / menu bar icon lists the tunnels
//! (a check mark on the running ones, a click starts or stops one), and
//! closing the last main window while tunnels run and no terminal or SSH
//! session is live hides the window instead of quitting. Without an icon the
//! user can see (it could not be created, or GNOME without the AppIndicator
//! extension) nothing changes: closing quits, as before.
//!
//! The rules are pure functions ([`on_close`], [`stays_in_background`],
//! [`tray_menu`]); the rest is wiring to Tauri.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use jafari_core::session::SshCredentials;
use jafari_core::tunnels::TunnelState;
use jafari_core::{Core, CoreEvent};
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Listener, Manager, Runtime};

use crate::main_windows::{self, MAIN_LABEL, is_main_label};

/// The UI's «Выход» / «Завершить Jafari Terminal»: the close that follows is a
/// quit, never a trip to the background. Must match `app/background.ts`.
pub const QUIT_REQUESTED_EVENT: &str = "jafari-terminal://quit-requested";

const TRAY_ID: &str = "jafari-terminal-tray";
/// Every item of the icon's menu has an id under this prefix; the global
/// menu handler ignores everything else (app menu, context menus).
const MENU_PREFIX: &str = "jafari-terminal-tray:";

/// Tunnels listed in the menu; the rest are counted in one «Ещё N» item.
pub(crate) const MAX_TUNNEL_ITEMS: usize = 20;
/// Longer tunnel names are cut with «…» (menus do not wrap).
const NAME_MAX: usize = 48;

const OPEN_LABEL: &str = "Открыть Jafari Terminal";
const TUNNELS_LABEL: &str = "Туннели";
const NO_TUNNELS_LABEL: &str = "Нет сохранённых туннелей";
/// Apple HIG: «Quit App Name»; Windows and Linux: «Выход».
const QUIT_LABEL: &str = if cfg!(target_os = "macos") {
    "Завершить Jafari Terminal"
} else {
    "Выход"
};

/// The tray «Выход» question when sessions are live.
const QUIT_QUESTION: &str = "Выйти из Jafari Terminal?";
const QUIT_BUTTON: &str = if cfg!(target_os = "macos") {
    "Завершить"
} else {
    "Выйти"
};

const NOTICE_TITLE: &str = "Jafari Terminal работает в фоне: туннели активны";
const NOTICE_BODY: &str = if cfg!(target_os = "macos") {
    "Открыть окно или завершить Jafari Terminal — значок в строке меню или в Dock."
} else if cfg!(windows) {
    "Открыть окно или выйти — значок Jafari Terminal в области уведомлений."
} else {
    "Открыть окно или выйти — значок Jafari Terminal на панели."
};

// ---- rules ---------------------------------------------------------------

/// What the shell knows when the user closes a main window.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Situation {
    /// The `runInBackground` setting.
    pub enabled: bool,
    /// The tray / menu bar icon exists and can be seen.
    pub icon: bool,
    /// The close is a quit («Выход», ⌘Q).
    pub quitting: bool,
    /// Tunnels starting, running or reconnecting.
    pub active_tunnels: usize,
    /// Terminal and SSH sessions not over yet.
    pub live_sessions: usize,
    /// Main windows other than the one closing.
    pub other_windows: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OnClose {
    /// Hide the window; the app stays with its icon and the tunnels run on.
    Hide,
    /// The usual path: the session question if sessions are live, then the
    /// window closes (and with the last one, see [`stays_in_background`]).
    Proceed,
}

/// Closing a main window. Only the last one hides, only with nothing that
/// would be lost unseen (a live session asks first and is ended), and only
/// with an icon to come back through.
pub(crate) fn on_close(s: Situation) -> OnClose {
    if s.other_windows == 0 && s.live_sessions == 0 && background(s) {
        OnClose::Hide
    } else {
        OnClose::Proceed
    }
}

/// The last window is gone (closed after the session question, or by the UI
/// directly): `true` = keep the process for the tunnels instead of exiting.
pub(crate) fn stays_in_background(s: Situation) -> bool {
    background(s)
}

fn background(s: Situation) -> bool {
    s.enabled && s.icon && !s.quitting && s.active_tunnels > 0
}

/// A tunnel that holds a port or is getting one: what keeps the app around.
pub(crate) fn is_active(state: TunnelState) -> bool {
    matches!(
        state,
        TunnelState::Starting | TunnelState::Running | TunnelState::Reconnecting
    )
}

// ---- menu model ----------------------------------------------------------

/// A saved tunnel and its state, as the menu needs them.
#[derive(Clone, Copy, Debug)]
pub(crate) struct TunnelEntry<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub state: TunnelState,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TunnelItem {
    pub id: String,
    /// Already escaped for the menu (`&&` for a literal `&`).
    pub label: String,
    pub checked: bool,
}

/// The icon's tooltip and menu. Rebuilt only when this changes: a running
/// tunnel's traffic counters tick every second and must not redraw a menu.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TrayMenu {
    pub tooltip: String,
    pub tunnels: Vec<TunnelItem>,
    /// Tunnels beyond [`MAX_TUNNEL_ITEMS`].
    pub more: usize,
}

/// The menu for these tunnels: by name (as the Tunnels list sorts), a check
/// mark on the active ones, the transient and failed states named.
pub(crate) fn tray_menu(entries: &[TunnelEntry<'_>]) -> TrayMenu {
    let active = entries.iter().filter(|e| is_active(e.state)).count();
    let mut rows: Vec<(String, &TunnelEntry<'_>)> =
        entries.iter().map(|e| (display_name(e.name), e)).collect();
    rows.sort_by_cached_key(|(name, e)| (name.to_lowercase(), e.id.to_owned()));
    let tunnels = rows
        .iter()
        .take(MAX_TUNNEL_ITEMS)
        .map(|(name, e)| TunnelItem {
            id: e.id.to_owned(),
            label: escape_mnemonic(&item_label(name, e.state)),
            checked: is_active(e.state),
        })
        .collect();
    TrayMenu {
        tooltip: format!("Jafari Terminal — туннели: {active}"),
        tunnels,
        more: entries.len().saturating_sub(MAX_TUNNEL_ITEMS),
    }
}

/// One line, at most [`NAME_MAX`] characters, never empty.
fn display_name(name: &str) -> String {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        "без имени".to_owned()
    } else if name.chars().count() > NAME_MAX {
        let cut: String = name.chars().take(NAME_MAX - 1).collect();
        format!("{}…", cut.trim_end())
    } else {
        name
    }
}

fn item_label(name: &str, state: TunnelState) -> String {
    match state {
        TunnelState::Starting => format!("{name} — запуск…"),
        TunnelState::Reconnecting => format!("{name} — переподключение…"),
        TunnelState::Error => format!("{name} — ошибка"),
        TunnelState::Running | TunnelState::Stopped => name.to_owned(),
    }
}

/// Menus on every OS read `&` as the mnemonic marker; `&&` is a literal one.
fn escape_mnemonic(text: &str) -> String {
    text.replace('&', "&&")
}

/// What a click on one of the icon's items asks for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum TrayAction {
    Open,
    Quit,
    Toggle(String),
}

pub(crate) fn menu_id(action: &TrayAction) -> String {
    match action {
        TrayAction::Open => format!("{MENU_PREFIX}open"),
        TrayAction::Quit => format!("{MENU_PREFIX}quit"),
        TrayAction::Toggle(id) => format!("{MENU_PREFIX}tunnel:{id}"),
    }
}

/// Our item ids back to actions; ids of other menus give `None`.
pub(crate) fn parse_menu_id(id: &str) -> Option<TrayAction> {
    match id.strip_prefix(MENU_PREFIX)? {
        "open" | "more" => Some(TrayAction::Open),
        "quit" => Some(TrayAction::Quit),
        rest => rest
            .strip_prefix("tunnel:")
            .filter(|t| (1..=64).contains(&t.len()))
            .map(|t| TrayAction::Toggle(t.to_owned())),
    }
}

// ---- state ---------------------------------------------------------------

/// Background-mode state, managed by [`crate::build`].
#[derive(Debug, Default)]
pub struct Background {
    /// `runInBackground`, as last read from the core.
    enabled: AtomicBool,
    /// `systemNotifications`: the one-time notice follows it.
    notifications: AtomicBool,
    /// `confirmCloseWithSessions` is off: tray «Выход» does not ask either.
    skip_close_question: AtomicBool,
    /// The icon was created without an error.
    icon: AtomicBool,
    /// The UI announced «Выход» ([`QUIT_REQUESTED_EVENT`]); taken by the next
    /// close request.
    quit_requested: AtomicBool,
    /// The close in progress is a quit: the last window going ends the app,
    /// even after the session question.
    quitting: AtomicBool,
    /// «Работает в фоне» was announced in this run.
    announced: AtomicBool,
    /// The app is exiting: leave the icon alone.
    exiting: AtomicBool,
    /// The menu as last given to the icon; `None` = rebuild on next update.
    shown: Mutex<Option<TrayMenu>>,
    /// One new main window at a time (two «Открыть» clicks, a second launch).
    reopening: Mutex<()>,
}

impl Background {
    fn shown(&self) -> std::sync::MutexGuard<'_, Option<TrayMenu>> {
        self.shown.lock().unwrap_or_else(|p| p.into_inner())
    }
}

fn load(flag: &AtomicBool) -> bool {
    flag.load(Ordering::SeqCst)
}

// ---- wiring --------------------------------------------------------------

/// Called once from `setup`: listens for «Выход» from the UI, handles the
/// icon's menu, and follows the setting and the tunnels.
pub fn setup<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    app.listen(QUIT_REQUESTED_EVENT, move |_| {
        handle
            .state::<Background>()
            .quit_requested
            .store(true, Ordering::SeqCst);
    });
    // One global handler, registered once: an icon's own `on_menu_event`
    // would add another global handler every time the icon is recreated.
    app.on_menu_event(|app, event| {
        if let Some(action) = parse_menu_id(event.id().as_ref()) {
            on_action(app, action);
        }
    });
    let core = app.state::<Arc<Core>>().inner().clone();
    // Subscribed before the first read: nothing is missed in between.
    let mut rx = core.events().subscribe();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        use tokio::sync::broadcast::error::RecvError;
        follow_settings(&app, &core).await;
        loop {
            match rx.recv().await {
                Ok(CoreEvent::SettingsChanged) => follow_settings(&app, &core).await,
                Ok(CoreEvent::TunnelChanged { .. } | CoreEvent::TunnelsChanged)
                | Err(RecvError::Lagged(_)) => refresh(&app, &core).await,
                Ok(_) => {}
                Err(RecvError::Closed) => break,
            }
        }
    });
}

/// `RunEvent`s of the app loop (`run()` in lib.rs).
pub fn on_run_event<R: Runtime>(app: &AppHandle<R>, event: &tauri::RunEvent) {
    match event {
        // The last window is gone; `code: Some(_)` is `app.exit()` — a quit.
        tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } => {
            if keep_running(app) {
                api.prevent_exit();
            }
        }
        // macOS: a click on the Dock icon with no window shown.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => show_main(app),
        tauri::RunEvent::Exit => {
            if let Some(bg) = app.try_state::<Background>() {
                bg.exiting.store(true, Ordering::SeqCst);
            }
        }
        _ => {}
    }
}

/// `CloseRequested` on a main window, before the session question: `true` =
/// the window was hidden into the background (the caller prevents the
/// close). Also notes whether this close is a quit.
pub fn hide_on_close<R: Runtime>(window: &tauri::Window<R>, live_sessions: usize) -> bool {
    let Some(bg) = window.try_state::<Background>() else {
        return false;
    };
    let quitting = bg.quit_requested.swap(false, Ordering::SeqCst);
    bg.quitting.store(quitting, Ordering::SeqCst);
    let app = window.app_handle();
    let other_windows = app
        .webview_windows()
        .keys()
        .filter(|l| is_main_label(l) && l.as_str() != window.label())
        .count();
    let situation = Situation {
        enabled: load(&bg.enabled),
        icon: load(&bg.icon),
        quitting,
        active_tunnels: active_tunnels(app),
        live_sessions,
        other_windows,
    };
    // The D-Bus check (Linux) only when everything else says «hide».
    if on_close(situation) != OnClose::Hide || !icon_visible() {
        return false;
    }
    tracing::info!(
        tunnels = situation.active_tunnels,
        "last window hidden; tunnels keep running"
    );
    if let Err(e) = window.hide() {
        // A window that cannot hide closes as before.
        tracing::warn!(error = %e, "cannot hide the window");
        return false;
    }
    crate::window::close_aux_windows(app);
    announce(app);
    true
}

/// The last window went (after the session question): stay for the tunnels?
/// The sessions it showed are ended here — the user agreed to that.
fn keep_running<R: Runtime>(app: &AppHandle<R>) -> bool {
    let Some(bg) = app.try_state::<Background>() else {
        return false;
    };
    let quitting =
        bg.quitting.swap(false, Ordering::SeqCst) | bg.quit_requested.swap(false, Ordering::SeqCst);
    let situation = Situation {
        enabled: load(&bg.enabled),
        icon: load(&bg.icon),
        quitting,
        active_tunnels: active_tunnels(app),
        ..Situation::default()
    };
    if !stays_in_background(situation) || !icon_visible() {
        return false;
    }
    tracing::info!(
        tunnels = situation.active_tunnels,
        "last window closed; staying in the background"
    );
    let core = app.state::<Arc<Core>>().inner().clone();
    tauri::async_runtime::spawn(async move {
        let reports = core.sessions().shutdown().await;
        tracing::info!(
            sessions = reports.len(),
            "sessions ended for background mode"
        );
    });
    announce(app);
    true
}

fn active_tunnels<R: Runtime>(app: &AppHandle<R>) -> usize {
    app.state::<Arc<Core>>()
        .tunnels()
        .statuses()
        .iter()
        .filter(|s| is_active(s.state))
        .count()
}

/// Shows a main window: the hidden one, or a new one when the last was
/// closed (after the session question) while the app stayed in the
/// background. Tray «Открыть», the Dock icon, a second launch.
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = main_windows::primary_window(app) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    // Creating a window from a menu or app-loop handler deadlocks on
    // Windows (WebView2); from a task it does not.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = reopen_main(&app) {
            tracing::warn!(error = %e, "cannot open the main window again");
        }
    });
}

/// The main window again, as `run()` first builds it (the one path for main
/// windows: `tauri.conf.json`, the shared WebView data directory, the saved
/// placement restored before it shows).
fn reopen_main<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let bg = app.state::<Background>();
    let _one = bg.reopening.lock().unwrap_or_else(|p| p.into_inner());
    if main_windows::primary_window(app).is_some() {
        return Ok(()); // the other click won
    }
    // The new page takes `--workspace` requests that come meanwhile.
    app.state::<crate::StartupWorkspace>().rearm();
    main_windows::build_main_window(
        app,
        MAIN_LABEL,
        None,
        main_windows::Placement::Restored,
        None,
    )
    .map(drop)
}

/// Tray «Выход» quits for real (`app.exit` → the `Exit` cleanup stops the
/// tunnels and closes every session). With live sessions — in any window,
/// shown or not — one native question first, unless the user turned the
/// close question off.
fn quit<R: Runtime>(app: &AppHandle<R>) {
    let live = app
        .state::<Arc<Core>>()
        .sessions()
        .list()
        .iter()
        .filter(|s| crate::window::is_live(s.state))
        .count();
    let ask = live > 0 && !load(&app.state::<Background>().skip_close_question);
    let dialog = app.try_state::<tauri_plugin_dialog::Dialog<R>>();
    let (true, Some(dialog)) = (ask, dialog) else {
        app.exit(0);
        return;
    };
    use tauri_plugin_dialog::{MessageDialogButtons, MessageDialogKind};
    let handle = app.clone();
    dialog
        .message(format!(
            "Активные сессии ({live}) — локальные терминалы и SSH-подключения — \
             будут завершены, туннели остановятся."
        ))
        .title(QUIT_QUESTION)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            QUIT_BUTTON.to_owned(),
            "Отмена".to_owned(),
        ))
        .show(move |quit| {
            if quit {
                handle.exit(0);
            }
        });
}

fn on_action<R: Runtime>(app: &AppHandle<R>, action: TrayAction) {
    match action {
        TrayAction::Open => show_main(app),
        TrayAction::Quit => quit(app),
        TrayAction::Toggle(id) => {
            let core = app.state::<Arc<Core>>().inner().clone();
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let result = if is_active(core.tunnels().status(&id).state) {
                    core.tunnels().stop(&id).await.map(drop)
                } else {
                    // Saved credentials only, as auto-start; a tunnel that
                    // needs a password fails and says so in the app.
                    core.tunnels()
                        .start(&id, SshCredentials::default())
                        .await
                        .map(drop)
                };
                if let Err(e) = result {
                    tracing::info!(tunnel = %id, code = e.code(), "tray: tunnel not toggled");
                }
                // The native check mark flipped on click: redraw from the state.
                *app.state::<Background>().shown() = None;
                refresh(&app, &core).await;
            });
        }
    }
}

/// Reads the settings and adds or removes the icon to match.
async fn follow_settings<R: Runtime>(app: &AppHandle<R>, core: &Arc<Core>) {
    let Ok(settings) = core.settings().await else {
        return;
    };
    let bg = app.state::<Background>();
    bg.notifications
        .store(settings.system_notifications, Ordering::SeqCst);
    bg.skip_close_question
        .store(!settings.confirm_close_with_sessions, Ordering::SeqCst);
    let was = bg
        .enabled
        .swap(settings.run_in_background, Ordering::SeqCst);
    match (was, settings.run_in_background) {
        (false, true) => {
            let Some(menu) = current_menu(core).await else {
                return;
            };
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || create_icon(&handle, menu));
        }
        (true, false) => {
            bg.icon.store(false, Ordering::SeqCst);
            *bg.shown() = None;
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(icon) = handle.remove_tray_by_id(TRAY_ID) {
                    let _ = icon.set_visible(false);
                }
            });
            // Hidden with no icon left: bring the window back.
            let shown = app
                .webview_windows()
                .iter()
                .any(|(l, w)| is_main_label(l) && w.is_visible().unwrap_or(true));
            if !shown {
                show_main(app);
            }
        }
        _ => {}
    }
}

async fn current_menu(core: &Arc<Core>) -> Option<TrayMenu> {
    let tunnels = core.list_tunnels().await.ok()?;
    let statuses = core.tunnels().statuses();
    let state_of = |id: &str| {
        statuses
            .iter()
            .find(|s| s.id == id)
            .map_or(TunnelState::Stopped, |s| s.state)
    };
    let entries: Vec<TunnelEntry<'_>> = tunnels
        .iter()
        .map(|t| TunnelEntry {
            id: &t.id,
            name: &t.name,
            state: state_of(&t.id),
        })
        .collect();
    Some(tray_menu(&entries))
}

/// Tunnel events: update the icon's menu if what it shows changed.
async fn refresh<R: Runtime>(app: &AppHandle<R>, core: &Arc<Core>) {
    let bg = app.state::<Background>();
    if !load(&bg.icon) || load(&bg.exiting) {
        return;
    }
    let Some(menu) = current_menu(core).await else {
        return;
    };
    {
        let mut shown = bg.shown();
        if shown.as_ref() == Some(&menu) {
            return;
        }
        *shown = Some(menu.clone());
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(icon) = handle.tray_by_id(TRAY_ID) else {
            return;
        };
        match build_menu(&handle, &menu) {
            Ok(m) => {
                if let Err(e) = icon.set_menu(Some(m)) {
                    tracing::warn!(error = %e, "cannot update the tray menu");
                }
            }
            Err(e) => tracing::warn!(error = %e, "cannot build the tray menu"),
        }
        let _ = icon.set_tooltip(Some(&menu.tooltip));
    });
}

/// On the main thread. A failure (no notification area, no AppIndicator
/// library on Linux — that one panics inside `libappindicator-sys`) leaves
/// background mode off: closing quits as before.
fn create_icon<R: Runtime>(app: &AppHandle<R>, menu: TrayMenu) {
    let bg = app.state::<Background>();
    if !load(&bg.enabled) || load(&bg.exiting) || app.tray_by_id(TRAY_ID).is_some() {
        return;
    }
    let built = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| build_icon(app, &menu)));
    match built {
        Ok(Ok(_icon)) => {
            *bg.shown() = Some(menu);
            bg.icon.store(true, Ordering::SeqCst);
            tracing::info!("tray icon shown");
        }
        Ok(Err(e)) => tracing::warn!(error = %e, "no tray icon; background mode is off"),
        Err(_) => {
            tracing::warn!("no tray icon (AppIndicator library missing); background mode is off")
        }
    }
}

fn build_icon<R: Runtime>(app: &AppHandle<R>, menu: &TrayMenu) -> tauri::Result<TrayIcon<R>> {
    if cfg!(test) {
        // The mock runtime has no tray.
        return Err(tauri::Error::Io(std::io::Error::other("no tray in tests")));
    }
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(tauri::include_image!("icons/32x32.png"))
        .tooltip(&menu.tooltip)
        .menu(&build_menu(app, menu)?)
        // Windows: a left click opens the window, the menu is on the right
        // button. macOS: a menu bar extra shows its menu (HIG). Linux
        // (AppIndicator): any click shows the menu, no click events.
        .show_menu_on_left_click(!cfg!(windows))
        .on_tray_icon_event(|icon, event| {
            if cfg!(windows)
                && let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
            {
                show_main(icon.app_handle());
            }
        })
        .build(app)
}

fn build_menu<R: Runtime>(app: &AppHandle<R>, model: &TrayMenu) -> tauri::Result<Menu<R>> {
    let mut items: Vec<Box<dyn IsMenuItem<R>>> = Vec::new();
    if model.tunnels.is_empty() {
        items.push(Box::new(MenuItem::with_id(
            app,
            format!("{MENU_PREFIX}none"),
            NO_TUNNELS_LABEL,
            false,
            None::<&str>,
        )?));
    }
    for t in &model.tunnels {
        items.push(Box::new(CheckMenuItem::with_id(
            app,
            menu_id(&TrayAction::Toggle(t.id.clone())),
            &t.label,
            true,
            t.checked,
            None::<&str>,
        )?));
    }
    if model.more > 0 {
        items.push(Box::new(PredefinedMenuItem::separator(app)?));
        items.push(Box::new(MenuItem::with_id(
            app,
            format!("{MENU_PREFIX}more"),
            format!("Ещё {} — в окне Jafari Terminal…", model.more),
            true,
            None::<&str>,
        )?));
    }
    let refs: Vec<&dyn IsMenuItem<R>> = items.iter().map(|i| i.as_ref()).collect();
    let tunnels = Submenu::with_id_and_items(
        app,
        format!("{MENU_PREFIX}tunnels"),
        TUNNELS_LABEL,
        true,
        &refs,
    )?;
    let open = MenuItem::with_id(
        app,
        menu_id(&TrayAction::Open),
        OPEN_LABEL,
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(
        app,
        menu_id(&TrayAction::Quit),
        QUIT_LABEL,
        true,
        None::<&str>,
    )?;
    Menu::with_items(app, &[&open, &tunnels, &separator, &quit])
}

/// «Работает в фоне», once per run, if system notifications are on.
fn announce<R: Runtime>(app: &AppHandle<R>) {
    let bg = app.state::<Background>();
    if !load(&bg.notifications) || bg.announced.swap(true, Ordering::SeqCst) {
        return;
    }
    let Some(n) = app.try_state::<tauri_plugin_notification::Notification<R>>() else {
        return;
    };
    if let Err(e) = n.builder().title(NOTICE_TITLE).body(NOTICE_BODY).show() {
        tracing::warn!(error = %e, "cannot show the background notice");
    }
}

/// Whether the icon can be seen. Windows and macOS: it exists, so yes.
/// Linux: an AppIndicator icon shows only where a StatusNotifier watcher
/// runs (KDE, Xfce, Cinnamon, GNOME *with* the AppIndicator extension);
/// stock GNOME has none since 3.26 and the icon is silently invisible.
#[cfg(target_os = "linux")]
fn icon_visible() -> bool {
    match sni::watcher_present() {
        Some(present) => present,
        None => {
            tracing::warn!("cannot tell whether a tray is shown; not hiding");
            false
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn icon_visible() -> bool {
    true
}

/// `org.kde.StatusNotifierWatcher` on the session bus, asked with whichever
/// D-Bus tool the system has (the shell links no D-Bus library of its own).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod sni {
    const WATCHER: &str = "org.kde.StatusNotifierWatcher";
    /// All attempts together; the user is waiting for the window to close.
    #[cfg(target_os = "linux")]
    const DEADLINE: std::time::Duration = std::time::Duration::from_millis(1000);

    /// `Some(false)`: no watcher (stock GNOME); `None`: no tool could tell.
    #[cfg(target_os = "linux")]
    pub fn watcher_present() -> Option<bool> {
        let start = std::time::Instant::now();
        let gdbus = [
            "call",
            "--session",
            "--dest",
            "org.freedesktop.DBus",
            "--object-path",
            "/org/freedesktop/DBus",
            "--method",
            "org.freedesktop.DBus.NameHasOwner",
            WATCHER,
        ];
        let busctl = [
            "--user",
            "call",
            "org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
            "NameHasOwner",
            "s",
            WATCHER,
        ];
        let arg = format!("string:{WATCHER}");
        let dbus_send = [
            "--session",
            "--print-reply",
            "--dest=org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus.NameHasOwner",
            arg.as_str(),
        ];
        let tools: [(&str, &[&str]); 3] = [
            ("gdbus", &gdbus),
            ("busctl", &busctl),
            ("dbus-send", &dbus_send),
        ];
        for (program, args) in tools {
            let left = DEADLINE.checked_sub(start.elapsed())?;
            if let Some(answer) = run(program, args, left).as_deref().and_then(parse_reply) {
                return Some(answer);
            }
        }
        None
    }

    #[cfg(target_os = "linux")]
    fn run(program: &str, args: &[&str], timeout: std::time::Duration) -> Option<String> {
        use std::io::Read;
        use std::process::{Command, Stdio};
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let until = std::time::Instant::now() + timeout;
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break,
                Ok(Some(_)) | Err(_) => return None,
                Ok(None) if std::time::Instant::now() >= until => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(10)),
            }
        }
        let mut out = String::new();
        child.stdout.take()?.read_to_string(&mut out).ok()?;
        Some(out)
    }

    /// The boolean in a reply: gdbus `(true,)`, busctl `b true`, dbus-send
    /// `boolean true` (after a header line with no boolean words).
    pub fn parse_reply(out: &str) -> Option<bool> {
        out.split(|c: char| !c.is_ascii_alphanumeric())
            .find_map(|word| match word {
                "true" => Some(true),
                "false" => Some(false),
                _ => None,
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_situation() -> Situation {
        Situation {
            enabled: true,
            icon: true,
            quitting: false,
            active_tunnels: 1,
            live_sessions: 0,
            other_windows: 0,
        }
    }

    #[test]
    fn the_last_window_hides_only_with_everything_in_place() {
        assert_eq!(on_close(open_situation()), OnClose::Hide);
        let proceed = |change: fn(&mut Situation)| {
            let mut s = open_situation();
            change(&mut s);
            on_close(s)
        };
        // The setting is off (the default): closing quits as before.
        assert_eq!(proceed(|s| s.enabled = false), OnClose::Proceed);
        // No icon (GNOME without AppIndicator, no notification area): never
        // hide into something the user cannot see.
        assert_eq!(proceed(|s| s.icon = false), OnClose::Proceed);
        // Nothing to keep running.
        assert_eq!(proceed(|s| s.active_tunnels = 0), OnClose::Proceed);
        // Live sessions: the question first (the usual path).
        assert_eq!(proceed(|s| s.live_sessions = 2), OnClose::Proceed);
        // «Выход» / ⌘Q quits.
        assert_eq!(proceed(|s| s.quitting = true), OnClose::Proceed);
        // Another main window stays: this one simply closes.
        assert_eq!(proceed(|s| s.other_windows = 1), OnClose::Proceed);
    }

    #[test]
    fn after_the_session_question_the_tunnels_keep_the_app() {
        // The window is gone, its sessions are ended: sessions no longer count.
        let s = Situation {
            live_sessions: 3,
            ..open_situation()
        };
        assert!(stays_in_background(s));
        assert!(!stays_in_background(Situation {
            quitting: true,
            ..s
        }));
        assert!(!stays_in_background(Situation { icon: false, ..s }));
        assert!(!stays_in_background(Situation {
            enabled: false,
            ..s
        }));
        assert!(!stays_in_background(Situation {
            active_tunnels: 0,
            ..s
        }));
        assert!(!stays_in_background(Situation::default()));
    }

    #[test]
    fn active_means_holding_or_getting_a_port() {
        assert!(is_active(TunnelState::Starting));
        assert!(is_active(TunnelState::Running));
        assert!(is_active(TunnelState::Reconnecting));
        assert!(!is_active(TunnelState::Stopped));
        assert!(!is_active(TunnelState::Error));
    }

    fn entry<'a>(id: &'a str, name: &'a str, state: TunnelState) -> TunnelEntry<'a> {
        TunnelEntry { id, name, state }
    }

    #[test]
    fn menu_lists_tunnels_by_name_with_running_ones_checked() {
        let menu = tray_menu(&[
            entry("t3", "redis", TunnelState::Stopped),
            entry("t1", "Postgres prod", TunnelState::Running),
            entry("t2", "grafana", TunnelState::Reconnecting),
            entry("t4", "Kafka", TunnelState::Error),
            entry("t5", "admin", TunnelState::Starting),
        ]);
        assert_eq!(menu.tooltip, "Jafari Terminal — туннели: 3");
        let rows: Vec<(&str, &str, bool)> = menu
            .tunnels
            .iter()
            .map(|t| (t.id.as_str(), t.label.as_str(), t.checked))
            .collect();
        assert_eq!(
            rows,
            [
                ("t5", "admin — запуск…", true),
                ("t2", "grafana — переподключение…", true),
                ("t4", "Kafka — ошибка", false),
                ("t1", "Postgres prod", true),
                ("t3", "redis", false),
            ]
        );
        assert_eq!(menu.more, 0);
    }

    #[test]
    fn menu_without_tunnels_and_with_too_many() {
        let empty = tray_menu(&[]);
        assert_eq!(empty.tooltip, "Jafari Terminal — туннели: 0");
        assert!(empty.tunnels.is_empty());
        let names: Vec<String> = (0..MAX_TUNNEL_ITEMS + 3)
            .map(|i| format!("t{i:02}"))
            .collect();
        let entries: Vec<TunnelEntry<'_>> = names
            .iter()
            .map(|n| entry(n, n, TunnelState::Stopped))
            .collect();
        let menu = tray_menu(&entries);
        assert_eq!(menu.tunnels.len(), MAX_TUNNEL_ITEMS);
        assert_eq!(menu.more, 3);
        assert_eq!(menu.tunnels[0].label, "t00");
    }

    #[test]
    fn names_are_made_safe_for_a_menu() {
        let long = "x".repeat(NAME_MAX + 10);
        let menu = tray_menu(&[
            entry("a", "R&D  db\n", TunnelState::Stopped),
            entry("b", &long, TunnelState::Running),
            entry("c", "   ", TunnelState::Stopped),
        ]);
        assert_eq!(menu.tunnels[0].label, "R&&D db", "& is not a mnemonic");
        let cut = &menu.tunnels[1].label;
        assert_eq!(cut.chars().count(), NAME_MAX);
        assert!(cut.ends_with('…'));
        assert_eq!(menu.tunnels[2].label, "без имени");
    }

    #[test]
    fn the_menu_redraws_only_when_what_it_shows_changes() {
        let a = tray_menu(&[entry("t1", "db", TunnelState::Running)]);
        let b = tray_menu(&[entry("t1", "db", TunnelState::Running)]);
        assert_eq!(a, b, "traffic counters are not part of the menu");
        let c = tray_menu(&[entry("t1", "db", TunnelState::Stopped)]);
        assert_ne!(a, c);
    }

    #[test]
    fn menu_ids_round_trip_and_foreign_ids_are_ignored() {
        for action in [
            TrayAction::Open,
            TrayAction::Quit,
            TrayAction::Toggle("0b5e6c1a-tunnel".into()),
        ] {
            assert_eq!(parse_menu_id(&menu_id(&action)), Some(action));
        }
        assert_eq!(
            parse_menu_id("jafari-terminal-tray:more"),
            Some(TrayAction::Open)
        );
        assert_eq!(parse_menu_id("jafari-terminal-tray:none"), None);
        assert_eq!(parse_menu_id("jafari-terminal-tray:tunnels"), None);
        assert_eq!(parse_menu_id("jafari-terminal-tray:tunnel:"), None);
        assert_eq!(
            parse_menu_id(&format!("jafari-terminal-tray:tunnel:{}", "x".repeat(65))),
            None
        );
        // The app menu and context menus are not ours.
        assert_eq!(parse_menu_id("quit"), None);
        assert_eq!(parse_menu_id("open"), None);
    }

    #[test]
    fn dbus_replies_are_read_from_every_tool() {
        assert_eq!(sni::parse_reply("(true,)\n"), Some(true));
        assert_eq!(sni::parse_reply("(false,)\n"), Some(false));
        assert_eq!(sni::parse_reply("b true\n"), Some(true));
        assert_eq!(
            sni::parse_reply(
                "method return time=1764600000.1 sender=org.freedesktop.DBus -> \
                 destination=:1.99 serial=3 reply_serial=2\n   boolean false\n"
            ),
            Some(false)
        );
        assert_eq!(sni::parse_reply(""), None);
        assert_eq!(sni::parse_reply("Error: no such name"), None);
    }
}
