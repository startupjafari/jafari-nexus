//! Talking to Jafari Terminal Desktop: open a workspace in the running window, or
//! start the Desktop with that workspace when it is not running.

use std::path::PathBuf;
use std::time::Duration;

use jafari_core::Paths;
use jafari_core::control::{self, ControlError, ControlRequest};

use crate::exit::{self, CliError};

/// Desktop executable installed next to this one (all installers do that).
fn desktop_binary() -> Option<PathBuf> {
    let me = std::env::current_exe().ok()?;
    let dir = me.parent()?;
    let name = if cfg!(windows) {
        "jafari-terminal.exe"
    } else {
        "jafari-terminal"
    };
    let p = dir.join(name);
    p.is_file().then_some(p)
}

pub async fn open_workspace(paths: &Paths, id: &str, name: &str) -> Result<u8, CliError> {
    match control::request(paths, &ControlRequest::WorkspaceOpen { id: id.to_owned() }).await {
        Ok(_) => {
            println!("Opened workspace {name:?} in Jafari Terminal Desktop.");
            Ok(exit::OK)
        }
        Err(ControlError::NotRunning) => {
            let Some(bin) = desktop_binary() else {
                return Err(CliError::new(
                    exit::DESKTOP,
                    "Jafari Terminal Desktop is not running and was not found next to `jafari`",
                ));
            };
            std::process::Command::new(&bin)
                .arg("--workspace")
                .arg(id)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| {
                    CliError::new(
                        exit::DESKTOP,
                        format!("cannot start {}: {e}", bin.display()),
                    )
                })?;
            // Confirm it came up (the control channel answers).
            for _ in 0..50 {
                tokio::time::sleep(Duration::from_millis(200)).await;
                if control::request(paths, &ControlRequest::Ping).await.is_ok() {
                    println!("Started Jafari Terminal Desktop with workspace {name:?}.");
                    return Ok(exit::OK);
                }
            }
            Err(CliError::new(
                exit::DESKTOP,
                "Jafari Terminal Desktop was started but did not answer within 10 s",
            ))
        }
        Err(e) => Err(e.into()),
    }
}
