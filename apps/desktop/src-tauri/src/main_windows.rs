//! Several main windows (desktop UX Phase 5, task 20): «Новое окно», a tab
//! moved into a window of its own or into another open one, and which window
//! shows which session — so closing one window ends its sessions only.
//!
//! Every main window is built by [`build_main_window`], the path `run()` uses
//! for the first one: the same `tauri.conf.json` entry, the same WebView data
//! directory (Portable Mode, T23), built hidden and shown in place. The first
//! window is `main`; the others are `main-2`, `main-3`… (numbers are not
//! reused within a run). `capabilities/default.json` covers `main` and
//! `main-*`, so every main window has the same rights.
//!
//! Who shows what. The core runs sessions and does not know about windows.
//! Each window reports the sessions it shows (`app_window_sessions`); moving
//! a tab hands its sessions over explicitly ([`MainWindows::hand_over`]), so
//! a window closing right after a move cannot take them along. Closing a
//! window that is not the last one ends the sessions it shows
//! ([`on_destroyed`]); the last one quits (the core ends everything on exit).
//!
//! The primary window is the lowest-numbered one open (`main` while it is
//! there): it autosaves its tabs (the `autosave` workspace) and is the one a
//! second launch or `jafari workspace open` brings forward. Other windows are
//! not saved and do not come back on the next start.
//!
//! Moving a tab keeps its output whole: before the source window copies a
//! terminal's screen, the session's output is held in the shell
//! ([`HoldingSink`], `app_tab_detach`); the receiving window attaches with
//! `app_session_adopt`, which sends what was held first and then the live
//! output ([`HandoverSink`]). While held, flow control stops reading the
//! shell once 1 MiB is waiting (ADR-0007), so nothing is dropped.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use jafari_core::bench::FrameSink;
use jafari_core::{Core, CoreError, CoreResult};
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewWindow};

use crate::chrome;
use crate::window::{self, WebviewDataDir};

/// The first main window (`tauri.conf.json`); its entry is the template of
/// every other one.
pub const MAIN_LABEL: &str = "main";
const EXTRA_PREFIX: &str = "main-";

/// Payload [`MainWindowsInfo`]: a main window opened or closed. Global; must
/// match `app/windows.ts`.
pub const MAIN_WINDOWS_EVENT: &str = "jafari-terminal://main-windows";
/// Payload: the label of the main window that got the focus (the macOS menu
/// bar acts on it). Global; must match `app/windows.ts`.
pub const MAIN_FOCUSED_EVENT: &str = "jafari-terminal://main-focused";
/// Payload [`IncomingTab`]: a tab moved into this open window. Sent to that
/// window only; must match `app/windows.ts`.
pub const TAB_INCOMING_EVENT: &str = "jafari-terminal://tab-incoming";

/// A moved tab: its layout plus each pane's screen (scrollback included).
/// Generous for a split tab with long scrollback, small next to the IPC's
/// own limits.
pub const TAB_PAYLOAD_MAX: usize = 32 << 20;
/// Sessions in one moved tab (a tab has a few panes; this is a sanity cap).
pub const TAB_SESSIONS_MAX: usize = 64;
/// Sessions one window may report.
const WINDOW_SESSIONS_MAX: usize = 4096;

/// `main` or `main-<n>` (n ≥ 2, no leading zero).
pub fn is_main_label(label: &str) -> bool {
    label == MAIN_LABEL || extra_number(label).is_some()
}

/// The number of `main-<n>`; `main` is 1.
fn window_number(label: &str) -> Option<u32> {
    if label == MAIN_LABEL {
        Some(1)
    } else {
        extra_number(label)
    }
}

fn extra_number(label: &str) -> Option<u32> {
    let n = label.strip_prefix(EXTRA_PREFIX)?;
    if n.is_empty() || n.starts_with('0') || !n.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    n.parse::<u32>().ok().filter(|&n| n >= 2)
}

/// A main window other than the first: not restored by the window-state
/// plugin (it opens next to the window it came from instead).
pub fn is_extra_main(label: &str) -> bool {
    extra_number(label).is_some()
}

/// A session id as the core makes them (a UUID); anything else is refused
/// before it reaches the state.
fn valid_session_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// The main windows open now (except `except`), lowest number first.
fn open_main_labels<R: Runtime>(app: &AppHandle<R>, except: Option<&str>) -> Vec<String> {
    let mut labels: Vec<String> = app
        .webview_windows()
        .into_keys()
        .filter(|l| is_main_label(l) && Some(l.as_str()) != except)
        .collect();
    labels.sort_by_key(|l| window_number(l).unwrap_or(u32::MAX));
    labels
}

/// The primary window: the lowest-numbered main window open.
pub fn primary_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    open_main_labels(app, None)
        .first()
        .and_then(|l| app.get_webview_window(l))
}

/// What [`MAIN_WINDOWS_EVENT`] carries.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MainWindowsInfo {
    /// The window that autosaves (empty when none is open).
    pub primary: String,
    /// Main windows open, lowest number first.
    pub windows: Vec<String>,
}

impl MainWindowsInfo {
    fn from_labels(windows: Vec<String>) -> Self {
        Self {
            primary: windows.first().cloned().unwrap_or_default(),
            windows,
        }
    }
}

/// One main window, for «Переместить в окно».
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MainWindowInfo {
    pub label: String,
    pub title: String,
    pub primary: bool,
    /// The window that asked.
    pub current: bool,
}

/// A tab on its way to another window: an opaque payload for the receiving
/// page (layout, screens) and the sessions it carries.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabHandoff {
    pub payload: String,
    pub sessions: Vec<String>,
}

impl TabHandoff {
    fn validate(&self) -> CoreResult<()> {
        if self.payload.is_empty() || self.payload.len() > TAB_PAYLOAD_MAX {
            return Err(CoreError::invalid("payload", "1 byte to 32 MiB"));
        }
        if self.sessions.len() > TAB_SESSIONS_MAX {
            return Err(CoreError::invalid("sessions", "at most 64"));
        }
        if !self.sessions.iter().all(|s| valid_session_id(s)) {
            return Err(CoreError::invalid("sessions", "session ids"));
        }
        Ok(())
    }
}

/// What [`TAB_INCOMING_EVENT`] carries.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingTab {
    /// The window it is for (pages check it).
    pub label: String,
    pub payload: String,
}

/// A session to hold while its tab moves, with the size its terminal has
/// now (see [`detach`]).
#[derive(Clone, Debug, Deserialize)]
pub struct DetachRequest {
    pub id: String,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
}

// ---- state ---------------------------------------------------------------

/// Which window shows which session, tabs waiting for their new window, and
/// output held while a tab moves.
#[derive(Debug, Default)]
pub struct MainWindows(Mutex<State>);

#[derive(Debug)]
struct State {
    /// The next `main-<n>`.
    next: u32,
    /// Session id → the main window that shows it.
    owners: HashMap<String, String>,
    /// Window label → the tab its page takes on start (once).
    payloads: HashMap<String, String>,
    /// Session id → output held while its tab moves.
    held: HashMap<String, Held>,
    /// The user confirmed «Выход»: windows go without ending sessions one by
    /// one (the core ends them all on exit).
    quitting: bool,
}

impl Default for State {
    fn default() -> Self {
        Self {
            next: 2,
            owners: HashMap::new(),
            payloads: HashMap::new(),
            held: HashMap::new(),
            quitting: false,
        }
    }
}

impl MainWindows {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// A label for a new main window, never handed out before in this run.
    pub fn next_label(&self) -> String {
        let mut s = self.lock();
        let n = s.next;
        s.next = s.next.saturating_add(1);
        format!("{EXTRA_PREFIX}{n}")
    }

    /// A window says which sessions it shows now. It gains the ones nobody
    /// shows and loses the ones it left out; a session another window shows
    /// changes hands only by [`Self::hand_over`] or adoption.
    pub fn report(&self, label: &str, ids: &[String]) {
        let mut s = self.lock();
        s.owners
            .retain(|id, owner| owner != label || ids.iter().any(|i| i == id));
        for id in ids {
            s.owners
                .entry(id.clone())
                .or_insert_with(|| label.to_owned());
        }
    }

    /// The sessions `label` shows.
    pub fn owned(&self, label: &str) -> Vec<String> {
        let mut ids: Vec<String> = self
            .lock()
            .owners
            .iter()
            .filter(|(_, owner)| owner.as_str() == label)
            .map(|(id, _)| id.clone())
            .collect();
        ids.sort_unstable();
        ids
    }

    /// The sessions of a moving tab now belong to `to`: those `from` shows
    /// and those nobody shows (another window's sessions stay where they are).
    pub fn hand_over(&self, from: &str, to: &str, ids: &[String]) {
        let mut s = self.lock();
        for id in ids {
            let owner = s.owners.entry(id.clone()).or_insert_with(|| to.to_owned());
            if owner == from {
                *owner = to.to_owned();
            }
        }
    }

    /// `label` shows the session now (it attached to it).
    fn claim(&self, label: &str, id: &str) {
        self.lock().owners.insert(id.to_owned(), label.to_owned());
    }

    /// Keeps a moving tab for the window `label` until its page takes it.
    pub fn stash(&self, label: &str, payload: String) {
        self.lock().payloads.insert(label.to_owned(), payload);
    }

    /// The tab waiting for `label`, once.
    pub fn take_payload(&self, label: &str) -> Option<String> {
        self.lock().payloads.remove(label)
    }

    /// A window is gone: what it showed, to be ended (nothing when the app
    /// is quitting — the core ends everything then).
    pub fn closed(&self, label: &str) -> Vec<String> {
        let mut s = self.lock();
        s.payloads.remove(label);
        let mut ids: Vec<String> = s
            .owners
            .iter()
            .filter(|(_, owner)| owner.as_str() == label)
            .map(|(id, _)| id.clone())
            .collect();
        ids.sort_unstable();
        for id in &ids {
            s.owners.remove(id);
            s.held.remove(id);
        }
        if s.quitting { Vec::new() } else { ids }
    }

    pub fn set_quitting(&self) {
        self.lock().quitting = true;
    }

    pub fn quitting(&self) -> bool {
        self.lock().quitting
    }

    /// The held output of a session (made on first use).
    fn hold(&self, id: &str) -> Held {
        self.lock().held.entry(id.to_owned()).or_default().clone()
    }

    fn take_held(&self, id: &str) -> Option<Held> {
        self.lock().held.remove(id)
    }
}

// ---- held output -------------------------------------------------------------

/// Output of a session whose tab is moving, until a window takes it.
type Held = Arc<Mutex<HeldFrames>>;

#[derive(Default)]
struct HeldFrames {
    frames: Vec<Vec<u8>>,
    /// Set once handed over: late frames go straight there, in order.
    out: Option<Box<dyn FrameSink>>,
}

impl std::fmt::Debug for HeldFrames {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HeldFrames")
            .field("frames", &self.frames.len())
            .field("handed_over", &self.out.is_some())
            .finish()
    }
}

fn lock_held(held: &Held) -> MutexGuard<'_, HeldFrames> {
    held.lock().unwrap_or_else(|p| p.into_inner())
}

/// The session's consumer while its tab moves: keeps the frames. The core's
/// flow control pauses the session at its high watermark, since nobody
/// acknowledges them.
struct HoldingSink(Held);

impl FrameSink for HoldingSink {
    fn send(&mut self, frame: Vec<u8>) -> Result<(), String> {
        let mut held = lock_held(&self.0);
        match held.out.as_mut() {
            Some(out) => out.send(frame),
            None => {
                held.frames.push(frame);
                Ok(())
            }
        }
    }
}

/// Sends what was held to `out`, once; frames still reaching the holding
/// sink afterwards (the session had not switched yet) follow it there.
fn release_held<S: FrameSink + Clone + 'static>(held: &Held, out: &S) -> Result<(), String> {
    let mut h = lock_held(held);
    if h.out.is_some() {
        return Ok(());
    }
    let mut sink = out.clone();
    let frames = std::mem::take(&mut h.frames);
    h.out = Some(Box::new(out.clone()));
    for frame in frames {
        sink.send(frame)?;
    }
    Ok(())
}

/// The new window's consumer: what was held goes first, then live output.
struct HandoverSink<S> {
    held: Option<Held>,
    out: S,
}

impl<S: FrameSink + Clone + 'static> FrameSink for HandoverSink<S> {
    fn send(&mut self, frame: Vec<u8>) -> Result<(), String> {
        if let Some(held) = self.held.take() {
            release_held(&held, &self.out)?;
        }
        self.out.send(frame)
    }
}

/// Binary frames over a Channel (as `commands::ChannelSink`), cloneable so
/// held output and live output share the channel.
#[derive(Clone)]
struct ChannelOut(Channel<InvokeResponseBody>);

impl FrameSink for ChannelOut {
    fn send(&mut self, frame: Vec<u8>) -> Result<(), String> {
        self.0
            .send(InvokeResponseBody::Raw(frame))
            .map_err(|e| e.to_string())
    }
}

/// Holds the output of sessions whose tab is about to move. Each comes with
/// its terminal's current size: a resize to that same size (no SIGWINCH,
/// the PTY keeps its size) returns once the session has switched to holding
/// — after it, nothing more goes to the old window.
pub async fn detach(
    core: &Core,
    windows: &MainWindows,
    sessions: &[DetachRequest],
) -> CoreResult<()> {
    if sessions.len() > TAB_SESSIONS_MAX {
        return Err(CoreError::invalid("sessions", "at most 64"));
    }
    if !sessions.iter().all(|s| valid_session_id(&s.id)) {
        return Err(CoreError::invalid("sessions", "session ids"));
    }
    for s in sessions {
        let held = windows.hold(&s.id);
        core.sessions()
            .attach(&s.id, Box::new(HoldingSink(held)))
            .await?;
        if let (Some(cols), Some(rows)) = (s.cols, s.rows) {
            // An ended SSH session refuses resizes; the order is what counts.
            let _ = core.sessions().resize(&s.id, cols, rows).await;
        }
    }
    Ok(())
}

/// Attaches `label`'s channel to a session: what was held while its tab
/// moved first, then the live output. Also the way back for the source
/// window when a move fails.
async fn adopt(
    core: &Core,
    windows: &MainWindows,
    label: &str,
    id: &str,
    out: ChannelOut,
) -> CoreResult<()> {
    if !valid_session_id(id) {
        return Err(CoreError::invalid("id", "a session id"));
    }
    match windows.take_held(id) {
        None => core.sessions().attach(id, Box::new(out)).await?,
        Some(held) => {
            let sink = HandoverSink {
                held: Some(held.clone()),
                out: out.clone(),
            };
            core.sessions().attach(id, Box::new(sink)).await?;
            release_held(&held, &out).map_err(CoreError::Internal)?;
        }
    }
    windows.claim(label, id);
    Ok(())
}

// ---- windows -------------------------------------------------------------------

/// Where a new main window goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Placement {
    /// Where the window-state plugin put it last time (`main`).
    Restored,
    /// Next to the window it came from, a step down and right.
    Cascade,
    /// Under the pointer (a tab dropped outside the window).
    AtCursor,
}

/// Builds a main window from the `main` entry of `tauri.conf.json` with the
/// shared WebView data directory, hidden; places it; shows it. The one path
/// for every main window, so the chrome of all of them stays the same: the
/// title bar of this run (`chrome.rs`, ADR-0019) goes into the config, and
/// the page learns it before its first frame.
pub fn build_main_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    source: Option<&WebviewWindow<R>>,
    placement: Placement,
    dark: Option<bool>,
) -> tauri::Result<WebviewWindow<R>> {
    let Some(mut config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_LABEL)
        .cloned()
    else {
        return Err(tauri::Error::WindowNotFound);
    };
    config.label = label.to_owned();
    let chrome = app
        .try_state::<chrome::ChromeState>()
        .map(|s| s.info())
        .unwrap_or_else(|| chrome::ChromeState::default().info());
    chrome::configure(
        &mut config,
        chrome::frame(chrome::Platform::CURRENT, chrome.chrome),
    );
    let mut builder = tauri::WebviewWindowBuilder::from_config(app, &config)?
        .visible(false)
        .initialization_script(chrome::init_script(chrome));
    if let Some(dir) = app.try_state::<WebviewDataDir>().and_then(|d| d.0.clone()) {
        builder = builder.data_directory(dir);
    }
    if let Some(dark) = dark {
        builder = builder.background_color(window::background(dark));
    }
    let new = builder.build()?;
    if let Some(source) = source
        && placement != Placement::Restored
        && let Err(e) = place_next_to(app, &new, source, placement)
    {
        tracing::warn!(error = %e, "cannot place the new window; the OS does");
    }
    window::show_restored(&new)?;
    Ok(new)
}

/// The source's size (unless it fills the screen) and a spot next to it or
/// under the pointer. The on-screen check in `show_restored` has the last word.
fn place_next_to<R: Runtime>(
    app: &AppHandle<R>,
    new: &WebviewWindow<R>,
    source: &WebviewWindow<R>,
    placement: Placement,
) -> tauri::Result<()> {
    if source.is_maximized()? || source.is_fullscreen()? {
        return Ok(());
    }
    let scale = source.scale_factor()?;
    new.set_size(source.inner_size()?)?;
    let step = |logical: f64| (logical * scale).round() as i32;
    let from = source.outer_position()?;
    let cascade = PhysicalPosition::new(from.x + step(28.0), from.y + step(28.0));
    let at = match placement {
        // The pointer lands on the new window's tab bar, near its left end.
        Placement::AtCursor => match app.cursor_position() {
            Ok(p) if p.x != 0.0 || p.y != 0.0 => PhysicalPosition::new(
                p.x.round() as i32 - step(96.0),
                p.y.round() as i32 - step(20.0),
            ),
            _ => cascade,
        },
        _ => cascade,
    };
    new.set_position(at)
}

/// Tells every window which main windows are open.
fn announce<R: Runtime>(app: &AppHandle<R>, except: Option<&str>) {
    let info = MainWindowsInfo::from_labels(open_main_labels(app, except));
    if let Err(e) = app.emit(MAIN_WINDOWS_EVENT, &info) {
        tracing::warn!(error = %e, "cannot announce the main windows");
    }
}

/// «Новое окно», or a tab moved out of `source` into a window of its own.
/// The tab's sessions belong to the new window from here on, even before
/// its page runs. Returns the new label.
pub fn new_window<R: Runtime>(
    app: &AppHandle<R>,
    source: &WebviewWindow<R>,
    tab: Option<TabHandoff>,
    at_cursor: bool,
    dark: bool,
) -> CoreResult<String> {
    if let Some(tab) = &tab {
        tab.validate()?;
    }
    let windows = app.state::<MainWindows>();
    let label = windows.next_label();
    let moved = tab.map(|tab| {
        windows.hand_over(source.label(), &label, &tab.sessions);
        windows.stash(&label, tab.payload);
        tab.sessions
    });
    let placement = if at_cursor {
        Placement::AtCursor
    } else {
        Placement::Cascade
    };
    match build_main_window(app, &label, Some(source), placement, Some(dark)) {
        Ok(_) => {
            announce(app, None);
            Ok(label)
        }
        Err(e) => {
            // The tab stays where it was.
            windows.take_payload(&label);
            if let Some(ids) = moved {
                windows.hand_over(&label, source.label(), &ids);
            }
            Err(CoreError::Internal(format!("cannot open the window: {e}")))
        }
    }
}

/// A tab moved from `source` into the open main window `to`.
pub fn send_tab<R: Runtime>(
    app: &AppHandle<R>,
    source: &str,
    to: &str,
    tab: TabHandoff,
) -> CoreResult<()> {
    tab.validate()?;
    if to == source || !is_main_label(to) {
        return Err(CoreError::invalid("to", "another main window"));
    }
    let Some(target) = app.get_webview_window(to) else {
        return Err(CoreError::NotFound(format!("window {to}")));
    };
    let windows = app.state::<MainWindows>();
    windows.hand_over(source, to, &tab.sessions);
    let incoming = IncomingTab {
        label: to.to_owned(),
        payload: tab.payload,
    };
    if let Err(e) = app.emit_to(to, TAB_INCOMING_EVENT, &incoming) {
        windows.hand_over(to, source, &tab.sessions);
        return Err(CoreError::Internal(format!("cannot reach the window: {e}")));
    }
    let _ = target.unminimize();
    let _ = target.set_focus();
    Ok(())
}

/// Every main window with its title.
pub fn list<R: Runtime>(app: &AppHandle<R>, current: &str) -> Vec<MainWindowInfo> {
    let labels = open_main_labels(app, None);
    let primary = labels.first().cloned().unwrap_or_default();
    labels
        .into_iter()
        .filter_map(|label| {
            let w = app.get_webview_window(&label)?;
            Some(MainWindowInfo {
                title: w.title().unwrap_or_default(),
                primary: label == primary,
                current: label == current,
                label,
            })
        })
        .collect()
}

/// How many live sessions closing `window` ends: the ones it shows, or —
/// for the last main window, which quits — every live session.
pub fn sessions_lost_on_close<R: Runtime>(window: &tauri::Window<R>) -> usize {
    let live: Vec<String> = window
        .state::<Arc<Core>>()
        .sessions()
        .list()
        .into_iter()
        .filter(|s| window::is_live(s.state))
        .map(|s| s.id)
        .collect();
    let app = window.app_handle();
    if open_main_labels(app, Some(window.label())).is_empty() {
        return live.len();
    }
    let owned = app.state::<MainWindows>().owned(window.label());
    live.iter().filter(|id| owned.contains(id)).count()
}

/// A main window got the focus: the macOS menu bar follows it.
pub fn on_focused<R: Runtime>(window: &tauri::Window<R>) {
    if let Err(e) = window.app_handle().emit(MAIN_FOCUSED_EVENT, window.label()) {
        tracing::warn!(error = %e, "cannot announce the focused window");
    }
}

/// A main window is gone. The last one takes Settings and Diagnostics with
/// it (the app ends, or stays in the background without windows); any other
/// ends the sessions it showed — the user agreed to that when it closed —
/// and the next window up becomes the primary one.
pub fn on_destroyed<R: Runtime>(window: &tauri::Window<R>) {
    let app = window.app_handle();
    let label = window.label();
    let ended = app.state::<MainWindows>().closed(label);
    if open_main_labels(app, Some(label)).is_empty() {
        window::close_aux_windows(app);
        return;
    }
    announce(app, Some(label));
    if ended.is_empty() {
        return;
    }
    tracing::info!(window = %label, sessions = ended.len(), "window closed; ending its sessions");
    let core = app.state::<Arc<Core>>().inner().clone();
    tauri::async_runtime::spawn(async move {
        for id in ended {
            let _ = core.sessions().close(&id).await;
        }
    });
}

// ---- commands ------------------------------------------------------------------
//
// Thin `#[tauri::command]` wrappers live in `commands.rs`; these do the work.

/// `app_session_adopt`.
pub async fn adopt_command<R: Runtime>(
    window: &WebviewWindow<R>,
    core: &Core,
    id: &str,
    on_output: Channel<InvokeResponseBody>,
) -> CoreResult<()> {
    let windows = window.state::<MainWindows>();
    adopt(core, &windows, window.label(), id, ChannelOut(on_output)).await
}

/// `app_window_sessions`.
pub fn report_command(windows: &MainWindows, label: &str, ids: &[String]) -> CoreResult<()> {
    if ids.len() > WINDOW_SESSIONS_MAX || !ids.iter().all(|i| valid_session_id(i)) {
        return Err(CoreError::invalid("ids", "session ids"));
    }
    windows.report(label, ids);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn main_window_labels() {
        assert!(is_main_label("main"));
        assert!(is_main_label("main-2"));
        assert!(is_main_label("main-12"));
        for bad in [
            "main-",
            "main-1",
            "main-0",
            "main-02",
            "main-x",
            "main-2x",
            "mainframe",
            "settings",
            "diagnostics",
            "Main",
        ] {
            assert!(!is_main_label(bad), "{bad}");
        }
        assert!(!is_extra_main("main"));
        assert!(is_extra_main("main-3"));
        assert_eq!(window_number("main"), Some(1));
        assert_eq!(window_number("main-10"), Some(10));
    }

    #[test]
    fn labels_are_never_reused() {
        let w = MainWindows::default();
        assert_eq!(w.next_label(), "main-2");
        assert_eq!(w.next_label(), "main-3");
        assert_eq!(w.next_label(), "main-4");
    }

    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn windows_report_their_sessions_and_hand_them_over() {
        let w = MainWindows::default();
        w.report("main", &ids(&["a", "b", "c"]));
        assert_eq!(w.owned("main"), ids(&["a", "b", "c"]));
        // A tab with b and c moves to main-2; a stale report from main that
        // still lists them does not take them back.
        w.hand_over("main", "main-2", &ids(&["b", "c"]));
        w.report("main", &ids(&["a", "b", "c"]));
        assert_eq!(w.owned("main"), ids(&["a"]));
        assert_eq!(w.owned("main-2"), ids(&["b", "c"]));
        // main-2 reports what it shows; c closed there.
        w.report("main-2", &ids(&["b"]));
        assert_eq!(w.owned("main-2"), ids(&["b"]));
        // Nobody shows c now: the next window to report it gets it.
        w.report("main", &ids(&["a", "c"]));
        assert_eq!(w.owned("main"), ids(&["a", "c"]));
        // Another window's sessions are not handed over by a third one.
        w.hand_over("main-3", "main-4", &ids(&["a", "z"]));
        assert_eq!(w.owned("main"), ids(&["a", "c"]));
        assert_eq!(w.owned("main-4"), ids(&["z"]));
    }

    #[test]
    fn a_closed_window_gives_up_its_sessions_and_its_tab() {
        let w = MainWindows::default();
        w.report("main", &ids(&["a"]));
        w.report("main-2", &ids(&["b", "c"]));
        w.stash("main-2", "{}".into());
        assert_eq!(w.closed("main-2"), ids(&["b", "c"]));
        assert_eq!(w.take_payload("main-2"), None);
        assert!(w.owned("main-2").is_empty());
        assert_eq!(w.owned("main"), ids(&["a"]));
        // Quitting: the core ends everything; windows end nothing themselves.
        w.set_quitting();
        assert!(w.quitting());
        assert!(w.closed("main").is_empty());
    }

    #[test]
    fn a_tab_is_taken_once() {
        let w = MainWindows::default();
        w.stash("main-2", "tab".into());
        assert_eq!(w.take_payload("main"), None);
        assert_eq!(w.take_payload("main-2").as_deref(), Some("tab"));
        assert_eq!(w.take_payload("main-2"), None);
    }

    #[test]
    fn handoff_payloads_are_checked() {
        let ok = TabHandoff {
            payload: "{}".into(),
            sessions: ids(&["0b6c1f3e-6f0c-4c47-9d1c-2f7e5b1c9a10"]),
        };
        assert!(ok.validate().is_ok());
        let empty = TabHandoff {
            payload: String::new(),
            sessions: vec![],
        };
        assert!(empty.validate().is_err());
        let odd = TabHandoff {
            payload: "{}".into(),
            sessions: ids(&["../x"]),
        };
        assert!(odd.validate().is_err());
        let many = TabHandoff {
            payload: "{}".into(),
            sessions: (0..65).map(|i| format!("s{i}")).collect(),
        };
        assert!(many.validate().is_err());
        let big = TabHandoff {
            payload: "x".repeat(TAB_PAYLOAD_MAX + 1),
            sessions: vec![],
        };
        assert!(big.validate().is_err());
    }

    /// Records frames; clones share the record (as clones of a Channel do).
    #[derive(Clone, Default)]
    struct Recorder(Arc<Mutex<Vec<Vec<u8>>>>);

    impl FrameSink for Recorder {
        fn send(&mut self, frame: Vec<u8>) -> Result<(), String> {
            self.0.lock().unwrap().push(frame);
            Ok(())
        }
    }

    impl Recorder {
        fn text(&self) -> String {
            self.0
                .lock()
                .unwrap()
                .iter()
                .map(|f| String::from_utf8_lossy(f).into_owned())
                .collect()
        }
    }

    #[test]
    fn held_output_comes_first_then_the_live_output() {
        let held = Held::default();
        let mut holding = HoldingSink(held.clone());
        holding.send(b"one ".to_vec()).unwrap();
        holding.send(b"two ".to_vec()).unwrap();
        let out = Recorder::default();
        let mut handover = HandoverSink {
            held: Some(held.clone()),
            out: out.clone(),
        };
        // The session sends to its new consumer before the command released
        // the held frames: they go out first.
        handover.send(b"three ".to_vec()).unwrap();
        release_held(&held, &out).unwrap();
        handover.send(b"four".to_vec()).unwrap();
        assert_eq!(out.text(), "one two three four");
    }

    #[test]
    fn frames_that_reach_the_holding_sink_late_follow_in_order() {
        let held = Held::default();
        let mut holding = HoldingSink(held.clone());
        holding.send(b"a".to_vec()).unwrap();
        let out = Recorder::default();
        // Released before the session switched consumers…
        release_held(&held, &out).unwrap();
        // …so the holding sink still gets one: straight through.
        holding.send(b"b".to_vec()).unwrap();
        let mut handover = HandoverSink {
            held: Some(held.clone()),
            out: out.clone(),
        };
        handover.send(b"c".to_vec()).unwrap();
        release_held(&held, &out).unwrap();
        assert_eq!(out.text(), "abc", "nothing twice, nothing lost");
    }
}
