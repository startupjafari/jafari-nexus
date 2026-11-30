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
];

/// Adds the core, the IPC handler and the event bridge to a builder.
pub fn build<R: Runtime>(builder: tauri::Builder<R>, core: Arc<Core>) -> tauri::Builder<R> {
    builder
        .manage(core)
        .setup(|app| {
            forward_core_events(app.handle().clone());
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
    let core = match Core::open(paths) {
        Ok(c) => c,
        Err(e) => fatal(&format!("cannot open the database: {e}")),
    };
    let result = build(tauri::Builder::default(), core).run(tauri::generate_context!());
    if let Err(e) = result {
        tracing::error!(error = %e, "Tauri runtime failed");
        fatal(&e.to_string());
    }
    tracing::info!("Jafari Nexus stopped");
}

fn fatal(msg: &str) -> ! {
    tracing::error!("{msg}");
    eprintln!("Jafari Nexus: {msg}");
    std::process::exit(1);
}

#[cfg(test)]
mod tests;
