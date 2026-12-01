//! Nexus Desktop — Tauri 2 shell around `jafari-core`.

#![forbid(unsafe_code)]

use std::sync::Arc;

use jafari_core::{Core, CoreEvent, Paths, logging};
use tauri::{AppHandle, Emitter, Listener, Manager, Runtime};

mod command_names;
pub mod commands;
pub mod window;

pub use command_names::COMMANDS;
use window::CloseGuard;

/// Name of the Tauri event carrying [`jafari_core::CoreEvent`]s to the UI.
pub const CORE_EVENT: &str = "nexus://core-event";

macro_rules! nexus_commands {
    ($($name:ident),* $(,)?) => {
        /// Names actually registered, for the contract test.
        #[cfg(test)]
        pub(crate) const REGISTERED: &[&str] = &[$(stringify!($name)),*];

        fn invoke_handler<R: Runtime>()
        -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
            tauri::generate_handler![$(commands::$name),*]
        }
    };
}

nexus_commands![
    app_info,
    settings_get,
    settings_save,
    groups_list,
    group_create,
    group_update,
    group_delete,
    groups_reorder,
    ipc_ping,
    ipc_benchmark,
    stream_ack,
    shells_list,
    sessions_list,
    session_open_local,
    session_attach,
    session_write,
    session_resize,
    session_close,
    ui_log,
    profiles_list,
    profile_create,
    profile_update,
    profile_delete,
    profile_forget_password,
    known_hosts_list,
    known_host_delete,
    known_host_trust,
    known_hosts_import,
    secrets_status,
    vault_create,
    vault_unlock,
    vault_lock,
    session_open_ssh,
    session_reconnect,
    workspaces_list,
    workspace_save,
    workspace_open,
    workspace_delete,
    workspace_autosave_put,
    workspace_autosave_get,
    profile_set_favorite,
    sftp_open,
    sftp_reopen,
    sftp_close,
    sftp_list,
    sftp_mkdir,
    sftp_rename,
    sftp_remove,
    sftp_chmod,
    local_home,
    local_list,
    local_mkdir,
    local_rename,
    local_remove,
    local_chmod,
    transfer_upload,
    transfer_download,
    transfers_list,
    transfer_cancel,
    transfer_retry,
    transfer_resolve,
    transfers_clear,
    tunnels_list,
    tunnel_statuses,
    tunnel_create,
    tunnel_update,
    tunnel_delete,
    tunnel_start,
    tunnel_stop,
    tunnel_check_port,
    snippets_list,
    snippet_create,
    snippet_update,
    snippet_delete,
    snippets_export,
    snippets_import,
    command_assess,
    session_broadcast,
    session_set_logging,
    session_logs,
    session_log_export,
    session_log_delete,
    history_list,
    history_clear,
    app_take_startup_workspace,
    profile_probe,
    diagnostic_report,
    diagnostic_report_export,
    app_open_window,
];

/// A workspace for the UI to open as soon as it listens: `--workspace <id>`
/// at launch (`jafari workspace open` when the Desktop was not running), or
/// an open request (CLI, second launch) that came before the UI was up.
#[derive(Debug, Default)]
pub struct StartupWorkspace(std::sync::Mutex<StartupSlot>);

#[derive(Debug, Default)]
struct StartupSlot {
    id: Option<String>,
    /// The UI took the slot: it hears core events from then on.
    taken: bool,
}

impl StartupWorkspace {
    /// Keeps `id` for the UI if it has not taken the slot yet; `false` means
    /// it is listening already — deliver the request as an event.
    pub fn hold(&self, id: &str) -> bool {
        let mut slot = self.0.lock().unwrap_or_else(|p| p.into_inner());
        if slot.taken {
            return false;
        }
        slot.id = Some(id.to_owned());
        true
    }

    /// What the UI should open now, once; later requests arrive as events.
    pub fn take(&self) -> Option<String> {
        let mut slot = self.0.lock().unwrap_or_else(|p| p.into_inner());
        slot.taken = true;
        slot.id.take()
    }
}

/// The CLI control channel (ADR-0010); dropped (socket and token removed)
/// when the app exits.
#[derive(Debug, Default)]
struct Control(std::sync::Mutex<Option<jafari_core::control::ControlServer>>);

/// `--workspace <id>` from the command line, if any.
pub fn startup_workspace_arg(args: impl IntoIterator<Item = String>) -> Option<String> {
    let mut it = args.into_iter();
    while let Some(a) = it.next() {
        if a == "--workspace" {
            return it.next().filter(|id| !id.is_empty() && id.len() <= 64);
        }
        if let Some(id) = a.strip_prefix("--workspace=") {
            return Some(id.to_owned()).filter(|id| !id.is_empty() && id.len() <= 64);
        }
    }
    None
}

/// Another launch of the app (single-instance plugin; `args[0]` is the
/// program): focus this window, and for `--workspace <id>` open it here,
/// exactly as `jafari workspace open` asks over the control channel.
pub fn on_second_instance<R: Runtime>(app: &AppHandle<R>, args: Vec<String>) {
    bring_to_front(app);
    if let Some(id) = startup_workspace_arg(args.into_iter().skip(1)) {
        tracing::info!(%id, "second launch asked for a workspace");
        app.state::<Arc<Core>>()
            .events()
            .publish(CoreEvent::WorkspaceOpenRequested { id });
    }
}

/// Adds the core, the IPC handler and the event bridge to a builder.
pub fn build<R: Runtime>(builder: tauri::Builder<R>, core: Arc<Core>) -> tauri::Builder<R> {
    builder
        .manage(core)
        .manage(StartupWorkspace::default())
        .manage(Control::default())
        .manage(CloseGuard::default())
        // Closing the main window with live sessions asks first; Settings and
        // Diagnostics close without asking and go when the main window goes.
        .on_window_event(|w, event| {
            if w.label() != "main" {
                return;
            }
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => window::guard_close(w, api),
                tauri::WindowEvent::Destroyed => window::close_aux_windows(w.app_handle()),
                _ => {}
            }
        })
        .setup(|app| {
            forward_core_events(app.handle().clone());
            let handle = app.handle().clone();
            app.listen(window::CLOSE_ACK_EVENT, move |_| {
                handle.state::<CloseGuard>().ack();
            });
            let core = app.state::<Arc<Core>>().inner().clone();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                match jafari_core::control::ControlServer::start(core).await {
                    Ok(server) => {
                        *handle
                            .state::<Control>()
                            .0
                            .lock()
                            .unwrap_or_else(|p| p.into_inner()) = Some(server);
                    }
                    Err(e) => tracing::warn!(error = %e, "CLI control channel unavailable"),
                }
            });
            // Tunnels the user marked "start with the app".
            let core = app.state::<Arc<Core>>().inner().clone();
            tauri::async_runtime::spawn(async move { core.tunnels().autostart().await });
            Ok(())
        })
        .invoke_handler(invoke_handler())
}

/// Relays core events to the WebView as Tauri events.
fn forward_core_events<R: Runtime>(app: AppHandle<R>) {
    let core = app.state::<Arc<Core>>().inner().clone();
    let mut rx = core.events().subscribe();
    tauri::async_runtime::spawn(async move {
        use tokio::sync::broadcast::error::RecvError;
        loop {
            match rx.recv().await {
                Ok(event) => {
                    if let CoreEvent::WorkspaceOpenRequested { id } = &event {
                        bring_to_front(&app);
                        // Too early for the UI: it takes the request on start.
                        if app.state::<StartupWorkspace>().hold(id) {
                            continue;
                        }
                    }
                    if let Err(e) = app.emit(CORE_EVENT, &event) {
                        tracing::warn!(error = %e, "cannot emit core event");
                    }
                }
                Err(RecvError::Lagged(n)) => tracing::warn!(missed = n, "UI event relay lagged"),
                Err(RecvError::Closed) => break,
            }
        }
    });
}

/// The main window from `tauri.conf.json` (`create: false` there). In
/// Portable Mode its WebView storage lives next to the data, not in the OS
/// profile (threat model T23). Built hidden, so the window-state plugin can
/// put it back where it was before it is shown ([`window::show_restored`]).
fn main_window<R: Runtime>(
    app: &tauri::App<R>,
    webview_dir: Option<std::path::PathBuf>,
) -> tauri::Result<()> {
    let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
    else {
        return Err(tauri::Error::WindowNotFound);
    };
    let mut builder =
        tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?.visible(false);
    if let Some(dir) = webview_dir {
        builder = builder.data_directory(dir);
    }
    window::show_restored(&builder.build()?)
}

fn bring_to_front<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

pub fn run() {
    let paths = match Paths::detect() {
        Ok(p) => p,
        Err(e) => fatal(&format!("cannot determine data directories: {e}")),
    };
    if let Err(e) = paths.ensure() {
        fatal(&e.to_string());
    }
    let _log = match logging::init(&paths.log_dir) {
        Ok(g) => Some(g),
        Err(e) => {
            eprintln!("logging disabled: {e}");
            None
        }
    };
    tracing::info!(version = env!("CARGO_PKG_VERSION"), "Jafari Nexus starting");
    let webview_dir = paths.webview_dir();
    let portable = paths.portable;
    let window_state = window::window_state_plugin(&paths);
    let core = match Core::open(paths) {
        Ok(c) => c,
        Err(e) => fatal(&format!("cannot open the database: {e}")),
    };
    // single-instance goes first: a second launch only focuses this window
    // (and passes on `--workspace`).
    let mut shell =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            on_second_instance(app, args)
        }));
    if let Some(plugin) = window_state {
        shell = shell.plugin(plugin);
    }
    let shell = shell
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init());
    let app = match build(shell, core.clone()).build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(e) => fatal(&format!("cannot start the window: {e}")),
    };
    // The window-state plugin creates the OS config directory whenever it
    // saves, even with its file elsewhere: in Portable Mode a directory this
    // run made is removed again on exit (T23).
    let stray_config_dir = app
        .path()
        .app_config_dir()
        .ok()
        .filter(|dir| portable && !dir.exists());
    // Settings and Diagnostics open later with the same WebView storage.
    app.manage(window::WebviewDataDir(webview_dir.clone()));
    if let Err(e) = main_window(&app, webview_dir) {
        fatal(&format!("cannot open the window: {e}"));
    }
    if let Some(id) = startup_workspace_arg(std::env::args().skip(1)) {
        app.state::<StartupWorkspace>().hold(&id);
    }
    app.run(move |_app, event| {
        if let tauri::RunEvent::Exit = event {
            drop(
                _app.state::<Control>()
                    .0
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .take(),
            );
            // Close every terminal properly (ADR-0004) before the process ends.
            core.files().shutdown();
            tauri::async_runtime::block_on(core.tunnels().stop_all());
            let reports = tauri::async_runtime::block_on(core.sessions().shutdown());
            let unconfirmed = reports.iter().filter(|r| !r.confirmed).count();
            tracing::info!(
                sessions = reports.len(),
                unconfirmed,
                "Jafari Nexus stopped"
            );
            // Plugins handle `Exit` before this callback: the state is saved.
            if let Some(dir) = &stray_config_dir {
                // Only an empty directory is removed; anything else stays.
                let _ = std::fs::remove_dir(dir);
            }
        }
    });
}

fn fatal(msg: &str) -> ! {
    tracing::error!("{msg}");
    eprintln!("Jafari Nexus: {msg}");
    std::process::exit(1);
}

#[cfg(test)]
mod tests;
