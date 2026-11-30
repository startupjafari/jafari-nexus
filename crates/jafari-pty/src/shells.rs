//! Shell discovery: which local shells the user can open.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ShellSpec {
    /// Stable identifier, e.g. `bash`, `zsh`, `pwsh`, `cmd`.
    pub id: String,
    /// Human name for menus.
    pub name: String,
    #[ts(type = "string")]
    pub program: PathBuf,
    pub args: Vec<String>,
}

/// Available shells, the user's default first. Never empty on a sane system.
pub fn discover_shells() -> Vec<ShellSpec> {
    let mut found = Vec::new();
    platform_candidates(&mut found);
    let mut seen_ids = std::collections::HashSet::new();
    let mut seen_paths = std::collections::HashSet::new();
    found.retain(|s: &ShellSpec| {
        let canonical = std::fs::canonicalize(&s.program).unwrap_or_else(|_| s.program.clone());
        is_executable(&s.program) && seen_ids.insert(s.id.clone()) && seen_paths.insert(canonical)
    });
    found
}

/// Searches `PATH` for an executable (with `PATHEXT` semantics left to the caller).
#[cfg_attr(unix, allow(dead_code))]
pub(crate) fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|p| is_executable(p))
}

#[cfg(unix)]
fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p)
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(windows)]
fn is_executable(p: &Path) -> bool {
    p.is_file()
}

#[cfg(unix)]
fn platform_candidates(out: &mut Vec<ShellSpec>) {
    // Not shells a person types into.
    const SKIP: &[&str] = &[
        "nologin",
        "false",
        "true",
        "git-shell",
        "rbash",
        "screen",
        "tmux",
        "sync",
    ];
    let login_args = if cfg!(target_os = "macos") {
        // macOS terminals traditionally start login shells (profile, PATH).
        vec!["-l".to_owned()]
    } else {
        Vec::new()
    };
    let mut push = |path: PathBuf| {
        let Some(id) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            return;
        };
        if SKIP.contains(&id.as_str()) {
            return;
        }
        out.push(ShellSpec {
            name: display_name(&id),
            id,
            program: path,
            args: login_args.clone(),
        });
    };
    // The user's login shell first.
    if let Some(shell) = std::env::var_os("SHELL").filter(|s| !s.is_empty()) {
        push(PathBuf::from(shell));
    }
    if let Ok(list) = std::fs::read_to_string("/etc/shells") {
        for line in list.lines().map(str::trim) {
            if !line.is_empty() && !line.starts_with('#') {
                push(PathBuf::from(line));
            }
        }
    }
    for fallback in ["/bin/bash", "/bin/zsh", "/bin/sh"] {
        push(PathBuf::from(fallback));
    }
}

#[cfg(unix)]
fn display_name(id: &str) -> String {
    match id {
        "bash" => "Bash".into(),
        "zsh" => "Zsh".into(),
        "fish" => "fish".into(),
        "sh" => "sh".into(),
        "dash" => "Dash".into(),
        "ksh" | "mksh" => "KornShell".into(),
        "tcsh" | "csh" => "C shell".into(),
        "nu" => "Nushell".into(),
        other => other.into(),
    }
}

#[cfg(windows)]
fn platform_candidates(out: &mut Vec<ShellSpec>) {
    let system_root =
        PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()));
    let spec = |id: &str, name: &str, program: PathBuf, args: &[&str]| ShellSpec {
        id: id.into(),
        name: name.into(),
        program,
        args: args.iter().map(|a| (*a).to_owned()).collect(),
    };
    if let Some(pwsh) = which("pwsh.exe") {
        out.push(spec("pwsh", "PowerShell", pwsh, &["-NoLogo"]));
    }
    out.push(spec(
        "powershell",
        "Windows PowerShell",
        system_root.join("System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
        &["-NoLogo"],
    ));
    let cmd = std::env::var_os("ComSpec")
        .map(PathBuf::from)
        .unwrap_or_else(|| system_root.join("System32\\cmd.exe"));
    out.push(spec("cmd", "Командная строка (CMD)", cmd, &[]));
    let wsl = system_root.join("System32\\wsl.exe");
    if wsl.is_file() {
        out.push(spec("wsl", "WSL", wsl, &[]));
    }
    for base in ["ProgramFiles", "ProgramW6432"] {
        if let Some(dir) = std::env::var_os(base) {
            let bash = PathBuf::from(dir).join("Git\\bin\\bash.exe");
            if bash.is_file() {
                out.push(spec("git-bash", "Git Bash", bash, &["--login", "-i"]));
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_at_least_one_shell_and_ids_are_unique() {
        let shells = discover_shells();
        assert!(!shells.is_empty(), "no shell found");
        let mut ids: Vec<_> = shells.iter().map(|s| s.id.as_str()).collect();
        ids.sort();
        let before = ids.len();
        ids.dedup();
        assert_eq!(before, ids.len(), "duplicate ids: {shells:?}");
        for s in &shells {
            assert!(s.program.is_absolute(), "{s:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn login_shell_comes_first() {
        let Some(shell) = std::env::var_os("SHELL").filter(|s| !s.is_empty()) else {
            return;
        };
        let shells = discover_shells();
        let first = &shells[0];
        let canonical = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        assert_eq!(canonical(&first.program), canonical(Path::new(&shell)));
    }

    #[cfg(unix)]
    #[test]
    fn skips_non_interactive_entries() {
        assert!(
            discover_shells()
                .iter()
                .all(|s| s.id != "nologin" && s.id != "false")
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_offers_cmd_and_powershell() {
        let ids: Vec<_> = discover_shells().into_iter().map(|s| s.id).collect();
        assert!(ids.contains(&"cmd".to_owned()), "{ids:?}");
        assert!(ids.contains(&"powershell".to_owned()), "{ids:?}");
    }
}
