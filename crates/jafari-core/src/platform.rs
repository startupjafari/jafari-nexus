//! Facts about the machine the UI runs on that the WebView cannot see
//! (Phase 8 performance hardening; the OS accent colour, [`system_accent`];
//! the window buttons of the integrated title bar, [`window_controls`]).

mod accent;
mod button_layout;

pub use accent::{SYSTEM_ACCENT_ENV, SystemAccent, system_accent};
pub use button_layout::{
    BUTTON_LAYOUT_ENV, WindowControl, WindowControls, parse_button_layout, window_controls,
};

/// Overrides the detection: `1` = treat GL as software, `0` = as a GPU.
pub const SOFTWARE_GL_ENV: &str = "JAFARI_TERMINAL_SOFTWARE_GL";

/// Whether the WebView's GL is (likely) a software rasteriser or a slow
/// translation layer. There, WebGL terminals and WebKit's accelerated
/// compositing cost much more memory and CPU than they save (measured in
/// docs/testing/benchmarks/2026-12-01-phase8-hardening.md).
///
/// WebKitGTK and WKWebView mask the GPU name, so the decision is made here:
/// `LIBGL_ALWAYS_SOFTWARE`, WSL (WSLg renders through a D3D12 translation
/// layer), or Linux without any DRM render node.
pub fn software_gl_likely() -> bool {
    software_gl_from(
        std::env::var(SOFTWARE_GL_ENV).ok().as_deref(),
        std::env::var("LIBGL_ALWAYS_SOFTWARE").ok().as_deref(),
        linux_facts(),
    )
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct LinuxFacts {
    wsl: bool,
    render_node: bool,
}

fn linux_facts() -> Option<LinuxFacts> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let release = std::fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default();
    let render_node = std::fs::read_dir("/dev/dri")
        .map(|d| {
            d.filter_map(Result::ok)
                .any(|e| e.file_name().to_string_lossy().starts_with("renderD"))
        })
        .unwrap_or(false);
    Some(LinuxFacts {
        wsl: release.to_ascii_lowercase().contains("microsoft"),
        render_node,
    })
}

fn truthy(v: &str) -> bool {
    matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes")
}

fn software_gl_from(
    explicit: Option<&str>,
    libgl_software: Option<&str>,
    linux: Option<LinuxFacts>,
) -> bool {
    if let Some(v) = explicit.filter(|v| !v.trim().is_empty()) {
        return truthy(v);
    }
    if libgl_software.is_some_and(truthy) {
        return true;
    }
    match linux {
        Some(f) => f.wsl || !f.render_node,
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GPU: Option<LinuxFacts> = Some(LinuxFacts {
        wsl: false,
        render_node: true,
    });

    #[test]
    fn decision_table() {
        assert!(!software_gl_from(None, None, None), "Windows/macOS: GPU");
        assert!(
            !software_gl_from(None, None, GPU),
            "Linux with a render node"
        );
        assert!(software_gl_from(
            None,
            None,
            Some(LinuxFacts {
                wsl: false,
                render_node: false
            })
        ));
        assert!(software_gl_from(
            None,
            None,
            Some(LinuxFacts {
                wsl: true,
                render_node: true
            })
        ));
        assert!(software_gl_from(None, Some("1"), GPU));
        assert!(!software_gl_from(None, Some("0"), GPU));
        // The explicit override wins both ways.
        assert!(!software_gl_from(
            Some("0"),
            Some("1"),
            Some(LinuxFacts {
                wsl: true,
                render_node: false
            })
        ));
        assert!(software_gl_from(Some("yes"), None, None));
        assert!(!software_gl_from(Some(" "), None, GPU), "blank = not set");
    }
}
