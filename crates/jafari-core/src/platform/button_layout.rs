//! Which window buttons the integrated title bar shows, and on which side
//! (ADR-0019). Windows has one answer (minimize, maximize, close on the
//! right); macOS keeps its own traffic lights, so the app draws none; Linux
//! follows the desktop's `button-layout` setting, as GTK's header bars do.
//!
//! Read with `gsettings` like the accent colour (`accent.rs`): no new crates,
//! no `unsafe`, a short timeout, and any failure falls back to the desktop's
//! default — a window never ends up without the buttons it is expected to
//! have because a tool did not answer.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use ts_rs::TS;

/// Overrides the Linux layout, for checking the UI on any desktop: the
/// `button-layout` syntax, e.g. `close,minimize,maximize:` or
/// `:minimize,maximize,close`.
pub const BUTTON_LAYOUT_ENV: &str = "JAFARI_TERMINAL_BUTTON_LAYOUT";

/// How long an answer is reused: the UI asks again when a window gets focus,
/// so a layout changed in GNOME Tweaks shows up when the user comes back.
const FRESH_FOR: Duration = Duration::from_secs(2);
/// No real layout is anywhere near this long.
const LAYOUT_MAX: usize = 256;

/// A window button the app draws itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum WindowControl {
    Minimize,
    Maximize,
    Close,
}

/// The window buttons at the start (left) and the end (right) of the title
/// bar, in order. Both empty on macOS: the system draws the traffic lights.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct WindowControls {
    pub start: Vec<WindowControl>,
    pub end: Vec<WindowControl>,
}

impl WindowControls {
    fn end(end: &[WindowControl]) -> Self {
        Self {
            start: Vec::new(),
            end: end.to_vec(),
        }
    }
}

use WindowControl::{Close, Maximize, Minimize};

/// Windows (Title bar guidelines): minimize, maximize/restore, close, right.
const WINDOWS: [WindowControl; 3] = [Minimize, Maximize, Close];

/// The desktop a Linux session runs, as far as the button layout goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Desktop {
    /// GNOME and the desktops on its window-manager settings (Unity, Budgie,
    /// Pantheon): `org.gnome.desktop.wm.preferences`.
    Gnome,
    Cinnamon,
    Mate,
    /// KDE, Xfce, LXQt, tiling compositors…: no key we can read.
    Other,
}

impl Desktop {
    /// From `XDG_CURRENT_DESKTOP` (`ubuntu:GNOME`, `X-Cinnamon`, `MATE`…).
    fn detect(current_desktop: Option<&str>) -> Self {
        let names = current_desktop.unwrap_or_default().split(':');
        for name in names.map(|n| n.trim().to_ascii_lowercase()) {
            match name.as_str() {
                "gnome" | "gnome-classic" | "gnome-flashback" | "unity" | "budgie"
                | "budgie-desktop" | "pantheon" => return Self::Gnome,
                "x-cinnamon" | "cinnamon" => return Self::Cinnamon,
                "mate" => return Self::Mate,
                _ => {}
            }
        }
        Self::Other
    }

    /// `gsettings get <schema> <key>` for the layout, if the desktop has one.
    fn key(self) -> Option<(&'static str, &'static str)> {
        match self {
            Self::Gnome => Some(("org.gnome.desktop.wm.preferences", "button-layout")),
            Self::Cinnamon => Some(("org.cinnamon.desktop.wm.preferences", "button-layout")),
            Self::Mate => Some(("org.mate.Marco.general", "button-layout")),
            Self::Other => None,
        }
    }

    /// The desktop's own default, when its setting cannot be read: GNOME
    /// shows close only (`appmenu:close`); the others minimize, maximize and
    /// close on the right.
    fn default_layout(self) -> WindowControls {
        match self {
            Self::Gnome => WindowControls::end(&[Close]),
            Self::Cinnamon | Self::Mate | Self::Other => WindowControls::end(&WINDOWS),
        }
    }
}

/// The buttons the integrated title bar draws on this machine. Blocks for up
/// to the tool timeout on Linux the first time after [`FRESH_FOR`]: call it
/// off the UI thread.
pub fn window_controls() -> WindowControls {
    if cfg!(target_os = "windows") {
        WindowControls::end(&WINDOWS)
    } else if cfg!(target_os = "macos") {
        WindowControls::default()
    } else {
        static RECENT: Mutex<Option<(Instant, WindowControls)>> = Mutex::new(None);
        let mut recent = RECENT.lock().unwrap_or_else(|p| p.into_inner());
        let now = Instant::now();
        if let Some((at, value)) = recent.as_ref()
            && now.saturating_duration_since(*at) < FRESH_FOR
        {
            return value.clone();
        }
        let value = linux_controls(
            std::env::var(BUTTON_LAYOUT_ENV).ok().as_deref(),
            std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref(),
            |schema, key| {
                super::accent::run(std::ffi::OsStr::new("gsettings"), &["get", schema, key])
            },
        );
        *recent = Some((now, value.clone()));
        value
    }
}

/// The Linux decision: the override, else the desktop's setting, else its
/// default. `read` runs `gsettings get schema key`.
fn linux_controls(
    forced: Option<&str>,
    current_desktop: Option<&str>,
    read: impl FnOnce(&str, &str) -> Option<String>,
) -> WindowControls {
    if let Some(layout) = forced.and_then(parse_button_layout) {
        return layout;
    }
    let desktop = Desktop::detect(current_desktop);
    desktop
        .key()
        .and_then(|(schema, key)| read(schema, key))
        .and_then(|out| parse_button_layout(&unquote(&out)))
        .unwrap_or_else(|| desktop.default_layout())
}

/// `'appmenu:close'\n` (a GVariant string as gsettings prints it) → `appmenu:close`.
fn unquote(output: &str) -> String {
    let t = output.trim();
    let t = t.strip_prefix("@s ").unwrap_or(t);
    t.strip_prefix('\'')
        .and_then(|t| t.strip_suffix('\''))
        .or_else(|| t.strip_prefix('"').and_then(|t| t.strip_suffix('"')))
        .unwrap_or(t)
        .to_owned()
}

/// Parses Mutter's / GTK's `button-layout`: names before the colon go to the
/// start (left), after it to the end (right); without a colon everything is
/// at the start. Names other than minimize, maximize and close (`appmenu`,
/// `menu`, `icon`, `spacer`) are skipped, as is a button named twice. `None`
/// for text that is not a layout at all (too long, a "name" that is not a
/// lowercase word, such as an error message) — the caller then uses the
/// desktop's default. An empty layout is a valid choice: no buttons.
pub fn parse_button_layout(layout: &str) -> Option<WindowControls> {
    let layout = layout.trim();
    let word = |n: &str| {
        n.trim()
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b == b'-' || b == b'_')
    };
    if layout.len() > LAYOUT_MAX || !layout.split([':', ',']).all(word) {
        return None;
    }
    let (start, end) = layout.split_once(':').unwrap_or((layout, ""));
    let mut seen = Vec::new();
    let mut side = |names: &str| -> Vec<WindowControl> {
        names
            .split(',')
            .filter_map(|n| match n.trim() {
                "minimize" => Some(Minimize),
                "maximize" => Some(Maximize),
                "close" => Some(Close),
                _ => None,
            })
            .filter(|c| {
                let fresh = !seen.contains(c);
                seen.push(*c);
                fresh
            })
            .collect()
    };
    let start = side(start);
    // A second colon is not a third side: GTK ignores what follows it.
    let end = side(end.split(':').next().unwrap_or_default());
    Some(WindowControls { start, end })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(start: &[WindowControl], end: &[WindowControl]) -> WindowControls {
        WindowControls {
            start: start.to_vec(),
            end: end.to_vec(),
        }
    }

    #[test]
    fn gnome_and_ubuntu_layouts() {
        // GNOME's default: the app menu (not ours) left, close right.
        assert_eq!(
            parse_button_layout("appmenu:close"),
            Some(layout(&[], &[Close]))
        );
        // Ubuntu (Yaru): the three on the right.
        assert_eq!(
            parse_button_layout(":minimize,maximize,close"),
            Some(layout(&[], &[Minimize, Maximize, Close]))
        );
        // The classic left-handed layout (elementary, old Ubuntu).
        assert_eq!(
            parse_button_layout("close,minimize,maximize:"),
            Some(layout(&[Close, Minimize, Maximize], &[]))
        );
        assert_eq!(
            parse_button_layout("close:maximize"),
            Some(layout(&[Close], &[Maximize]))
        );
    }

    #[test]
    fn layout_odds_and_ends() {
        // Spacers, icons, menus and unknown names are skipped; spaces trimmed.
        assert_eq!(
            parse_button_layout("icon,spacer: minimize , close ,appmenu"),
            Some(layout(&[], &[Minimize, Close]))
        );
        // No colon: everything at the start (as GTK and Mutter read it).
        assert_eq!(
            parse_button_layout("close,maximize"),
            Some(layout(&[Close, Maximize], &[]))
        );
        // A button named twice appears once, where it was named first.
        assert_eq!(
            parse_button_layout("close:minimize,close"),
            Some(layout(&[Close], &[Minimize]))
        );
        // A third side does not exist.
        assert_eq!(
            parse_button_layout("close:minimize:maximize"),
            Some(layout(&[Close], &[Minimize]))
        );
        // Empty is a choice: no buttons at all.
        assert_eq!(parse_button_layout(""), Some(layout(&[], &[])));
        assert_eq!(parse_button_layout(":"), Some(layout(&[], &[])));
        // Not a layout.
        assert_eq!(parse_button_layout("close;rm -rf"), None);
        assert_eq!(parse_button_layout(&"close,".repeat(60)), None);
        assert_eq!(parse_button_layout("No such schema “x”"), None);
    }

    #[test]
    fn gsettings_quotes_are_removed() {
        assert_eq!(unquote("'appmenu:close'\n"), "appmenu:close");
        assert_eq!(unquote("@s ''\n"), "");
        assert_eq!(unquote("\"close:\""), "close:");
        assert_eq!(unquote("close"), "close");
    }

    #[test]
    fn desktops_and_their_keys() {
        assert_eq!(Desktop::detect(Some("GNOME")), Desktop::Gnome);
        assert_eq!(Desktop::detect(Some("ubuntu:GNOME")), Desktop::Gnome);
        assert_eq!(Desktop::detect(Some("Unity")), Desktop::Gnome);
        assert_eq!(Desktop::detect(Some("Budgie:GNOME")), Desktop::Gnome);
        assert_eq!(Desktop::detect(Some("X-Cinnamon")), Desktop::Cinnamon);
        assert_eq!(Desktop::detect(Some("MATE")), Desktop::Mate);
        assert_eq!(Desktop::detect(Some("KDE")), Desktop::Other);
        assert_eq!(Desktop::detect(Some("XFCE")), Desktop::Other);
        assert_eq!(Desktop::detect(None), Desktop::Other);
        assert_eq!(Desktop::Other.key(), None);
        assert_eq!(
            Desktop::Mate.key(),
            Some(("org.mate.Marco.general", "button-layout"))
        );
    }

    #[test]
    fn linux_follows_the_desktop_and_falls_back_to_its_default() {
        let asked = std::cell::RefCell::new(Vec::<String>::new());
        let answer = |out: Option<&'static str>| {
            let asked = &asked;
            move |schema: &str, key: &str| {
                asked.borrow_mut().push(format!("{schema} {key}"));
                out.map(str::to_owned)
            }
        };
        // Ubuntu: what gsettings says.
        assert_eq!(
            linux_controls(
                None,
                Some("ubuntu:GNOME"),
                answer(Some("'appmenu:minimize,maximize,close'\n"))
            ),
            layout(&[], &[Minimize, Maximize, Close])
        );
        assert_eq!(
            asked.borrow().as_slice(),
            ["org.gnome.desktop.wm.preferences button-layout"]
        );
        // gsettings failed or printed junk: GNOME's own default, close only.
        assert_eq!(
            linux_controls(None, Some("GNOME"), answer(None)),
            layout(&[], &[Close])
        );
        assert_eq!(
            linux_controls(None, Some("GNOME"), answer(Some("No such key\n"))),
            layout(&[], &[Close])
        );
        // Cinnamon has its own key.
        linux_controls(None, Some("X-Cinnamon"), answer(Some("':close'")));
        assert_eq!(
            asked.borrow().last().map(String::as_str),
            Some("org.cinnamon.desktop.wm.preferences button-layout")
        );
        // KDE and the rest: nothing to ask, the usual three on the right.
        let before = asked.borrow().len();
        assert_eq!(
            linux_controls(None, Some("KDE"), answer(Some("'close:'"))),
            layout(&[], &[Minimize, Maximize, Close])
        );
        assert_eq!(asked.borrow().len(), before, "no process for KDE");
        // The override wins without asking; junk in it is ignored.
        assert_eq!(
            linux_controls(Some("close,minimize:"), Some("GNOME"), answer(None)),
            layout(&[Close, Minimize], &[])
        );
        assert_eq!(asked.borrow().len(), before);
        assert_eq!(
            linux_controls(Some("x;y"), Some("KDE"), answer(None)),
            layout(&[], &[Minimize, Maximize, Close])
        );
    }

    #[test]
    fn this_machine_has_an_answer() {
        let c = window_controls();
        if cfg!(target_os = "windows") {
            assert_eq!(c, layout(&[], &[Minimize, Maximize, Close]));
        } else if cfg!(target_os = "macos") {
            assert_eq!(
                c,
                WindowControls::default(),
                "the traffic lights are native"
            );
        }
        // Linux: whatever the desktop says; each button at most once.
        let all: Vec<_> = c.start.iter().chain(&c.end).collect();
        for b in [Minimize, Maximize, Close] {
            assert!(all.iter().filter(|x| ***x == b).count() <= 1);
        }
    }
}
