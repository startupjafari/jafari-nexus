//! The accent colour the user picked in the OS — an option of the UI
//! (`Settings::use_system_accent`); the brand blue stays the default.
//!
//! Read with the OS's own tools instead of native APIs (no new crates, no
//! `unsafe`): `reg` on Windows, `defaults` on macOS, `gsettings` on GNOME.
//! Every read has a short timeout and any failure means "no accent", so the
//! UI keeps the brand blue. Answers are cached for a moment: several windows
//! asking at once (startup, focus) cost one process.

use std::ffi::OsString;
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde::Serialize;
use ts_rs::TS;

/// Overrides the detection, for checking the UI on any desktop:
/// `#rrggbb`, `#light,#dark`, or `none` (no accent).
pub const SYSTEM_ACCENT_ENV: &str = "JAFARI_TERMINAL_SYSTEM_ACCENT";

/// How long one OS tool may run before it is killed.
const TIMEOUT: Duration = Duration::from_millis(1500);
/// How long an answer is reused. Short: the UI asks again when a window gets
/// focus, so a colour changed in the OS shows up when the user comes back.
const FRESH_FOR: Duration = Duration::from_secs(2);
/// More than any of the tools prints for one value.
const OUTPUT_LIMIT: u64 = 16 * 1024;

/// An sRGB colour.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Rgb {
    pub const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }

    const fn hex24(v: u32) -> Self {
        Self::new((v >> 16) as u8, (v >> 8) as u8, v as u8)
    }

    /// `#rrggbb`.
    pub fn to_hex(self) -> String {
        format!("#{:02x}{:02x}{:02x}", self.r, self.g, self.b)
    }

    fn parse_hex(s: &str) -> Option<Self> {
        let h = s.trim().strip_prefix('#')?;
        if h.len() != 6 || !h.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        u32::from_str_radix(h, 16).ok().map(Self::hex24)
    }
}

/// The OS accent for the light and the dark appearance, `#rrggbb` each.
/// macOS and Windows have their own variant per appearance; GNOME has one
/// colour, sent twice. The UI still adjusts both for contrast.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SystemAccent {
    pub light: String,
    pub dark: String,
}

impl SystemAccent {
    fn new(light: Rgb, dark: Rgb) -> Self {
        Self {
            light: light.to_hex(),
            dark: dark.to_hex(),
        }
    }

    fn single(c: Rgb) -> Self {
        Self::new(c, c)
    }
}

/// The accent the user picked in the OS, or `None` where there is nothing to
/// follow: macOS «Multicolor» (Apple HIG: the app's own accent applies then),
/// a desktop other than GNOME 47+, or a tool that failed or timed out.
/// Blocks for up to a few seconds on the first call after [`FRESH_FOR`]:
/// call it off the UI thread.
pub fn system_accent() -> Option<SystemAccent> {
    static RECENT: Mutex<Recent> = Mutex::new(Recent {
        at: None,
        value: None,
    });
    cached(&RECENT, Instant::now(), detect)
}

#[derive(Debug)]
struct Recent {
    at: Option<Instant>,
    value: Option<SystemAccent>,
}

/// The last answer if it is fresh, else a new one from `read`. The lock is
/// held while reading, so concurrent callers wait for one read.
fn cached(
    slot: &Mutex<Recent>,
    now: Instant,
    read: impl FnOnce() -> Option<SystemAccent>,
) -> Option<SystemAccent> {
    let mut recent = slot.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(at) = recent.at
        && now.saturating_duration_since(at) < FRESH_FOR
    {
        return recent.value.clone();
    }
    let value = read();
    *recent = Recent {
        at: Some(now),
        value: value.clone(),
    };
    value
}

fn detect() -> Option<SystemAccent> {
    if let Some(forced) = std::env::var(SYSTEM_ACCENT_ENV)
        .ok()
        .and_then(|v| parse_override(&v))
    {
        return forced;
    }
    if cfg!(target_os = "windows") {
        windows()
    } else if cfg!(target_os = "macos") {
        macos()
    } else if cfg!(target_os = "linux") {
        gnome(std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref())
    } else {
        None
    }
}

/// [`SYSTEM_ACCENT_ENV`]: `Some(None)` = "no accent", `None` = not set or
/// not understood (detect as usual).
fn parse_override(v: &str) -> Option<Option<SystemAccent>> {
    let v = v.trim();
    if v.eq_ignore_ascii_case("none") {
        return Some(None);
    }
    let mut parts = v.split(',');
    let light = Rgb::parse_hex(parts.next()?)?;
    let dark = match parts.next() {
        Some(d) => Rgb::parse_hex(d)?,
        None => light,
    };
    if parts.next().is_some() {
        return None;
    }
    Some(Some(SystemAccent::new(light, dark)))
}

// ---- Windows -----------------------------------------------------------------

const WIN_ACCENT_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\Accent";
const WIN_DWM_KEY: &str = r"HKCU\Software\Microsoft\Windows\DWM";

/// `AccentPalette` first (Windows' own light and dark variants of the accent),
/// then the DWM accent (one colour for both).
fn windows() -> Option<SystemAccent> {
    let reg = windows_reg_exe();
    let palette = run(&reg, &["query", WIN_ACCENT_KEY, "/v", "AccentPalette"]);
    if let Some(accent) = palette.as_deref().and_then(parse_windows_palette) {
        return Some(accent);
    }
    run(&reg, &["query", WIN_DWM_KEY])
        .as_deref()
        .and_then(parse_windows_dwm)
}

/// `reg.exe` from System32, not whatever `reg` is first on the PATH.
fn windows_reg_exe() -> OsString {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let mut path = std::path::PathBuf::from(root);
    path.push("System32");
    path.push("reg.exe");
    path.into_os_string()
}

/// The data of value `name` of type `kind` in `reg query` output
/// (`    AccentColor    REG_DWORD    0xffd77800`).
fn reg_value<'a>(output: &'a str, name: &str, kind: &str) -> Option<&'a str> {
    output.lines().find_map(|line| {
        let mut t = line.split_whitespace();
        let (n, k, v) = (t.next()?, t.next()?, t.next()?);
        (n.eq_ignore_ascii_case(name) && k.eq_ignore_ascii_case(kind)).then_some(v)
    })
}

/// `AccentPalette` is REG_BINARY: 8 colours of 4 bytes (R, G, B, unused) —
/// Light3, Light2, Light1, the accent, Dark1, Dark2, Dark3, spare. Windows
/// generates them for contrast; WinUI fills accent controls with Dark1 in the
/// light theme and Light2 in the dark theme, and so do we.
fn parse_windows_palette(output: &str) -> Option<SystemAccent> {
    let hex = reg_value(output, "AccentPalette", "REG_BINARY")?;
    if hex.len() < 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let byte = |i: usize| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).ok();
    let colour = |n: usize| Some(Rgb::new(byte(4 * n)?, byte(4 * n + 1)?, byte(4 * n + 2)?));
    let (base, dark1, light2) = (colour(3)?, colour(4)?, colour(1)?);
    // An all-black palette is a broken value, not a choice.
    if base == Rgb::new(0, 0, 0) && light2 == base {
        return None;
    }
    Some(SystemAccent::new(dark1, light2))
}

fn reg_dword(output: &str, name: &str) -> Option<u32> {
    let v = reg_value(output, name, "REG_DWORD")?;
    let digits = v.strip_prefix("0x").or_else(|| v.strip_prefix("0X"))?;
    u32::from_str_radix(digits, 16).ok()
}

/// `reg query HKCU\…\DWM`: `AccentColor` is 0xAABBGGRR; `ColorizationColor`
/// (older systems, or never customised) is 0xAARRGGBB.
fn parse_windows_dwm(output: &str) -> Option<SystemAccent> {
    if let Some(v) = reg_dword(output, "AccentColor") {
        return Some(SystemAccent::single(Rgb::new(
            v as u8,
            (v >> 8) as u8,
            (v >> 16) as u8,
        )));
    }
    reg_dword(output, "ColorizationColor").map(|v| SystemAccent::single(Rgb::hex24(v)))
}

// ---- macOS -------------------------------------------------------------------

/// `defaults read -g AppleAccentColor`; a missing key (exit code 1) is
/// «Multicolor» and gives `None`.
fn macos() -> Option<SystemAccent> {
    run(
        std::ffi::OsStr::new("/usr/bin/defaults"),
        &["read", "-g", "AppleAccentColor"],
    )
    .as_deref()
    .and_then(parse_macos)
}

/// The accent index → Apple's system colour of that name (HIG Color, macOS
/// values), light and dark.
fn parse_macos(output: &str) -> Option<SystemAccent> {
    let (light, dark) = match output.trim().parse::<i32>().ok()? {
        -1 => (0x8e8e93, 0x98989d), // Graphite: systemGray
        0 => (0xff3b30, 0xff453a),  // Red
        1 => (0xff9500, 0xff9f0a),  // Orange
        2 => (0xffcc00, 0xffd60a),  // Yellow
        3 => (0x28cd41, 0x32d74b),  // Green
        4 => (0x007aff, 0x0a84ff),  // Blue
        5 => (0xaf52de, 0xbf5af2),  // Purple
        6 => (0xff2d55, 0xff375f),  // Pink
        _ => return None,
    };
    Some(SystemAccent::new(Rgb::hex24(light), Rgb::hex24(dark)))
}

// ---- GNOME -------------------------------------------------------------------

/// GNOME 47+: `gsettings get org.gnome.desktop.interface accent-color`. Only
/// under GNOME (`XDG_CURRENT_DESKTOP`): elsewhere the key, if installed at all,
/// is not what the desktop paints with. Older GNOME has no key: `None`.
fn gnome(current_desktop: Option<&str>) -> Option<SystemAccent> {
    if !is_gnome(current_desktop) {
        return None;
    }
    run(
        std::ffi::OsStr::new("gsettings"),
        &["get", "org.gnome.desktop.interface", "accent-color"],
    )
    .as_deref()
    .and_then(parse_gnome)
}

/// `GNOME`, `ubuntu:GNOME`, `GNOME-Classic:GNOME`…
fn is_gnome(current_desktop: Option<&str>) -> bool {
    current_desktop.is_some_and(|d| d.split(':').any(|p| p.trim().eq_ignore_ascii_case("gnome")))
}

/// `'teal'` → the libadwaita accent colour of that name.
fn parse_gnome(output: &str) -> Option<SystemAccent> {
    let name = output.trim().trim_matches(|c| c == '\'' || c == '"');
    let c = match name {
        "blue" => 0x3584e4,
        "teal" => 0x2190a4,
        "green" => 0x3a944a,
        "yellow" => 0xc88800,
        "orange" => 0xed5b00,
        "red" => 0xe62d42,
        "pink" => 0xd56199,
        "purple" => 0x9141ac,
        "slate" => 0x6f8396,
        _ => return None,
    };
    Some(SystemAccent::single(Rgb::hex24(c)))
}

// ---- running the tools ---------------------------------------------------------

/// Runs `program` without a console window, stdin or stderr, and returns its
/// standard output if it exits successfully within [`TIMEOUT`]. The output is
/// read on its own thread, so a tool that leaves the pipe open to a child of
/// its own cannot hang the caller. Also used for the window button layout
/// (`button_layout.rs`).
pub(super) fn run(program: &std::ffi::OsStr, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().ok()?;
    let stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.take(OUTPUT_LIMIT).read_to_end(&mut buf);
        let _ = tx.send(buf);
    });
    let deadline = Instant::now() + TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                tracing::debug!(?program, "platform: the tool did not answer in time");
                return None;
            }
        }
    };
    if !status.success() {
        return None;
    }
    let out = rx
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .ok()?;
    Some(String::from_utf8_lossy(&out).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn accent(light: &str, dark: &str) -> Option<SystemAccent> {
        Some(SystemAccent {
            light: light.into(),
            dark: dark.into(),
        })
    }

    #[test]
    fn windows_palette_gives_dark1_for_light_and_light2_for_dark() {
        let out = "\r\n\
            HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Accent\r\n\
            \x20   AccentPalette    REG_BINARY    99EBFF004CC2FF000091F8000078D4000067C000003E9200001A6800F7630C00\r\n\
            \r\n";
        assert_eq!(parse_windows_palette(out), accent("#0067c0", "#4cc2ff"));
        // Lower-case digits and a longer value are fine.
        let lower = out
            .replace("99EBFF", "99ebff")
            .replace("F7630C00", "F7630C0000000000");
        assert_eq!(parse_windows_palette(&lower), accent("#0067c0", "#4cc2ff"));
    }

    #[test]
    fn windows_palette_rejects_damaged_values() {
        let line = |data: &str| format!("    AccentPalette    REG_BINARY    {data}\r\n");
        assert_eq!(parse_windows_palette(&line("0078D400")), None, "too short");
        assert_eq!(parse_windows_palette(&line(&"Z".repeat(64))), None);
        assert_eq!(parse_windows_palette(&line(&"0".repeat(64))), None);
        assert_eq!(parse_windows_palette(""), None);
        // reg's error text (value missing) — anything but the value line.
        assert_eq!(
            parse_windows_palette(
                "ERROR: The system was unable to find the specified registry key or value.\r\n"
            ),
            None
        );
        // Another value of the same name but another type.
        assert_eq!(
            parse_windows_palette("    AccentPalette    REG_SZ    0078D4\r\n"),
            None
        );
    }

    #[test]
    fn windows_dwm_accent_is_abgr_and_colorization_is_argb() {
        let out = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\DWM\r\n\
            \x20   Composition    REG_DWORD    0x1\r\n\
            \x20   ColorizationColor    REG_DWORD    0xc40078d7\r\n\
            \x20   AccentColor    REG_DWORD    0xffd77800\r\n\
            \x20   ColorPrevalence    REG_DWORD    0x0\r\n";
        assert_eq!(parse_windows_dwm(out), accent("#0078d7", "#0078d7"));
        // No AccentColor (older systems): ColorizationColor, ARGB.
        let older = "    ColorizationColor    REG_DWORD    0xC4E81123\r\n";
        assert_eq!(parse_windows_dwm(older), accent("#e81123", "#e81123"));
        assert_eq!(
            parse_windows_dwm("    AccentColor    REG_DWORD    ffd77800\r\n"),
            None
        );
        assert_eq!(
            parse_windows_dwm("    AccentColor    REG_DWORD    0xnope\r\n"),
            None
        );
        assert_eq!(parse_windows_dwm(""), None);
    }

    #[test]
    fn macos_accent_index_maps_to_system_colours() {
        assert_eq!(parse_macos("4\n"), accent("#007aff", "#0a84ff"));
        assert_eq!(parse_macos("-1\n"), accent("#8e8e93", "#98989d"));
        assert_eq!(parse_macos("0"), accent("#ff3b30", "#ff453a"));
        assert_eq!(parse_macos(" 6 \n"), accent("#ff2d55", "#ff375f"));
        for i in -1..=6 {
            assert!(parse_macos(&i.to_string()).is_some(), "{i}");
        }
        // Unknown indexes from a future macOS, junk and an empty answer.
        assert_eq!(parse_macos("7"), None);
        assert_eq!(parse_macos("-2"), None);
        assert_eq!(parse_macos("blue"), None);
        assert_eq!(parse_macos(""), None);
    }

    #[test]
    fn gnome_accent_names_map_to_libadwaita_colours() {
        assert_eq!(parse_gnome("'teal'\n"), accent("#2190a4", "#2190a4"));
        assert_eq!(parse_gnome("'blue'"), accent("#3584e4", "#3584e4"));
        assert_eq!(parse_gnome("\"slate\"\n"), accent("#6f8396", "#6f8396"));
        for name in [
            "blue", "teal", "green", "yellow", "orange", "red", "pink", "purple", "slate",
        ] {
            assert!(parse_gnome(&format!("'{name}'\n")).is_some(), "{name}");
        }
        assert_eq!(parse_gnome("'magenta'"), None);
        assert_eq!(parse_gnome("No such key “accent-color”\n"), None);
        assert_eq!(parse_gnome(""), None);
    }

    #[test]
    fn gsettings_is_asked_only_under_gnome() {
        assert!(is_gnome(Some("GNOME")));
        assert!(is_gnome(Some("ubuntu:GNOME")));
        assert!(is_gnome(Some("GNOME-Classic:GNOME")));
        assert!(!is_gnome(Some("KDE")));
        assert!(!is_gnome(Some("X-Cinnamon")));
        assert!(!is_gnome(Some("")));
        assert!(!is_gnome(None));
        // Not GNOME: no process, no accent.
        assert_eq!(gnome(Some("KDE")), None);
        assert_eq!(gnome(None), None);
    }

    #[test]
    fn override_from_the_environment() {
        assert_eq!(
            parse_override("#E01B24"),
            Some(accent("#e01b24", "#e01b24"))
        );
        assert_eq!(
            parse_override(" #c01c28,#f66151 "),
            Some(accent("#c01c28", "#f66151"))
        );
        assert_eq!(parse_override("none"), Some(None));
        assert_eq!(parse_override("NONE"), Some(None));
        for junk in [
            "",
            "red",
            "#12345",
            "#1234567",
            "#a,#b",
            "#aaaaaa,#bbbbbb,#cccccc",
        ] {
            assert_eq!(parse_override(junk), None, "{junk:?}");
        }
    }

    #[test]
    fn answers_are_reused_for_a_moment() {
        let slot = Mutex::new(Recent {
            at: None,
            value: None,
        });
        let t0 = Instant::now();
        let mut reads = 0;
        let mut read = |v: &str| {
            reads += 1;
            accent(v, v)
        };
        assert_eq!(
            cached(&slot, t0, || read("#111111")),
            accent("#111111", "#111111")
        );
        // Within FRESH_FOR: the same answer, no new read.
        assert_eq!(
            cached(&slot, t0 + Duration::from_millis(500), || read("#222222")),
            accent("#111111", "#111111")
        );
        // Later: asked again, and "no accent" is remembered as such.
        assert_eq!(cached(&slot, t0 + FRESH_FOR, || None), None);
        assert_eq!(
            cached(&slot, t0 + FRESH_FOR + Duration::from_millis(1), || read(
                "#333333"
            )),
            None
        );
        assert_eq!(reads, 1);
    }

    #[test]
    fn hex_round_trip() {
        assert_eq!(Rgb::new(0, 0x78, 0xd4).to_hex(), "#0078d4");
        assert_eq!(Rgb::parse_hex("#0078D4"), Some(Rgb::new(0, 0x78, 0xd4)));
        assert_eq!(Rgb::parse_hex("0078d4"), None);
        assert_eq!(Rgb::parse_hex("#+078d4"), None);
    }
}
