//! Nexus Desktop — Tauri 2 shell around `jafari-core`.

#![forbid(unsafe_code)]

use std::sync::Arc;

use jafari_core::{Core, Paths, logging};
use tauri::{AppHandle, Emitter, Manager, Runtime};

mod command_names;
pub mod commands;

pub use command_names::COMMANDS;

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
];

/// A workspace to open once the window is up (`jafari workspace open` when
/// the Desktop was not running: `jafari-nexus --workspace <id>`).
#[derive(Debug, Default)]
pub struct StartupWorkspace(pub std::sync::Mutex<Option<String>>);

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

/// Adds the core, the IPC handler and the event bridge to a builder.
pub fn build<R: Runtime>(builder: tauri::Builder<R>, core: Arc<Core>) -> tauri::Builder<R> {
    builder
        .manage(core)
        .manage(StartupWorkspace::default())
        .manage(Control::default())
        .setup(|app| {
            forward_core_events(app.handle().clone());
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
                    if let jafari_core::CoreEvent::WorkspaceOpenRequested { .. } = &event {
                        bring_to_front(&app);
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
/// profile (threat model T23).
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
    let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?;
    if let Some(dir) = webview_dir {
        builder = builder.data_directory(dir);
    }
    builder.build()?;
    Ok(())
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
    let core = match Core::open(paths) {
        Ok(c) => c,
        Err(e) => fatal(&format!("cannot open the database: {e}")),
    };
    let app = match build(tauri::Builder::default(), core.clone()).build(tauri::generate_context!())
    {
        Ok(app) => app,
        Err(e) => fatal(&format!("cannot start the window: {e}")),
    };
    if let Err(e) = main_window(&app, webview_dir) {
        fatal(&format!("cannot open the window: {e}"));
    }
    if let Some(id) = startup_workspace_arg(std::env::args().skip(1)) {
        *app.state::<StartupWorkspace>()
            .0
            .lock()
            .unwrap_or_else(|p| p.into_inner()) = Some(id);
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
