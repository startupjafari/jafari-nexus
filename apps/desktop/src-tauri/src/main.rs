// Hide the console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    configure_webkit();
    jafari_terminal_desktop::run();
}

/// WebKitGTK's accelerated compositing over software GL (WSLg, machines
/// without a GPU driver) costs ≈130 MiB and several % of a core at idle while
/// buying nothing for a terminal UI (Phase 8 benchmark). Turned off there,
/// unless the user already set the variable either way.
#[cfg(target_os = "linux")]
#[allow(unsafe_code)]
fn configure_webkit() {
    const VAR: &str = "WEBKIT_DISABLE_COMPOSITING_MODE";
    if std::env::var_os(VAR).is_none() && jafari_core::platform::software_gl_likely() {
        // SAFETY: called first thing in `main`, before Tauri, GTK or the
        // async runtime start any thread, so nothing reads the environment
        // concurrently.
        unsafe { std::env::set_var(VAR, "1") };
    }
}

#[cfg(not(target_os = "linux"))]
fn configure_webkit() {}
