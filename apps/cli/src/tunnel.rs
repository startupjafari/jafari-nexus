//! `jafari tunnel …`: in the running Desktop when there is one (so `stop`
//! works from anywhere), otherwise in this process until Ctrl+C.

use std::sync::Arc;
use std::time::Duration;

use jafari_core::control::{self, ControlError, ControlRequest};
use jafari_core::security::SecretString;
use jafari_core::session::SshCredentials;
use jafari_core::storage::TunnelProfile;
use jafari_core::tunnels::{TunnelState, TunnelStatus};
use jafari_core::{Core, CoreEvent, Paths};
use tokio::sync::broadcast;

use crate::auth::{AuthOptions, AuthState, on_failure};
use crate::exit::{self, CliError};
use crate::{lookup, output, prompt};

#[derive(Debug, Default)]
pub struct StartOptions {
    pub foreground: bool,
    pub password_stdin: bool,
    pub auth: AuthOptions,
}

async fn find(core: &Core, name: &str) -> Result<TunnelProfile, CliError> {
    let all = core.list_tunnels().await?;
    Ok(lookup::find(&all, name, "tunnel", |t| &t.id, |t| &t.name)?.clone())
}

fn state_name(s: TunnelState) -> &'static str {
    match s {
        TunnelState::Stopped => "stopped",
        TunnelState::Starting => "starting",
        TunnelState::Running => "running",
        TunnelState::Reconnecting => "reconnecting",
        TunnelState::Error => "error",
    }
}

pub async fn list(core: &Core, paths: &Paths, as_json: bool) -> Result<u8, CliError> {
    let all = core.list_tunnels().await?;
    let statuses: Option<Vec<Remote>> =
        match control::request(paths, &ControlRequest::TunnelStatuses).await {
            Ok(v) => serde_json::from_value::<Vec<serde_json::Value>>(v)
                .ok()
                .map(|v| v.into_iter().filter_map(status_from_json).collect()),
            Err(_) => None,
        };
    if as_json {
        let rows: Vec<serde_json::Value> = all
            .iter()
            .map(|t| {
                let mut v = serde_json::to_value(t).unwrap_or_default();
                if let Some(st) = statuses.as_ref() {
                    v["state"] = st
                        .iter()
                        .find(|s| s.id == t.id)
                        .map_or("stopped", |s| state_name(s.state))
                        .into();
                }
                v
            })
            .collect();
        println!(
            "{}",
            serde_json::to_string_pretty(&rows).unwrap_or_default()
        );
        return Ok(exit::OK);
    }
    let states: Vec<(String, String)> = statuses
        .unwrap_or_default()
        .into_iter()
        .map(|s| (s.id.clone(), state_name(s.state).to_owned()))
        .collect();
    if states.is_empty()
        && control::request(paths, &ControlRequest::Ping)
            .await
            .is_err()
    {
        eprintln!("(Jafari Terminal Desktop is not running: states are not shown)");
    }
    output::tunnels_table(core, &all, &states).await?;
    Ok(exit::OK)
}

/// A tunnel's state as the Desktop reports it (only what the CLI shows).
#[derive(Debug)]
struct Remote {
    id: String,
    state: TunnelState,
    listening: Option<String>,
    error: Option<jafari_core::ErrorPayload>,
}

fn status_from_json(v: serde_json::Value) -> Option<Remote> {
    let state = match v["state"].as_str()? {
        "running" => TunnelState::Running,
        "starting" => TunnelState::Starting,
        "reconnecting" => TunnelState::Reconnecting,
        "error" => TunnelState::Error,
        _ => TunnelState::Stopped,
    };
    Some(Remote {
        id: v["id"].as_str()?.to_owned(),
        state,
        listening: v["listening"].as_str().map(str::to_owned),
        error: serde_json::from_value(v["error"].clone()).ok(),
    })
}

pub async fn start(
    core: Arc<Core>,
    paths: &Paths,
    name: &str,
    opts: StartOptions,
) -> Result<u8, CliError> {
    let t = find(&core, name).await?;
    if !opts.foreground && !opts.password_stdin {
        match control::request(paths, &ControlRequest::TunnelStart { id: t.id.clone() }).await {
            Ok(_) => {
                // Report the outcome, not just "asked".
                for _ in 0..100 {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    let v = control::request(paths, &ControlRequest::TunnelStatuses).await?;
                    let st = v
                        .as_array()
                        .and_then(|a| a.iter().find(|s| s["id"] == t.id.as_str()).cloned())
                        .and_then(status_from_json);
                    match st {
                        Some(s) if s.state == TunnelState::Running => {
                            println!(
                                "Tunnel {:?} is running in Jafari Terminal Desktop on {}.",
                                t.name,
                                s.listening.unwrap_or_default()
                            );
                            return Ok(exit::OK);
                        }
                        Some(s) if s.state == TunnelState::Error => {
                            let e = s.error.map(|e| CliError::payload(&e)).unwrap_or_else(|| {
                                CliError::new(exit::CONNECTION, "the tunnel failed")
                            });
                            return Err(CliError::new(
                                e.code,
                                format!(
                                    "{} — start it from Jafari Terminal Desktop, or here with --foreground \
                                     to answer questions",
                                    e.message
                                ),
                            ));
                        }
                        _ => {}
                    }
                }
                return Err(CliError::new(
                    exit::CONNECTION,
                    "the tunnel did not start within 10 s",
                ));
            }
            Err(ControlError::NotRunning) => {
                eprintln!(
                    "Jafari Terminal Desktop is not running: the tunnel runs here until Ctrl+C."
                );
            }
            Err(e) => return Err(e.into()),
        }
    }
    foreground(core, t, opts).await
}

async fn foreground(core: Arc<Core>, t: TunnelProfile, opts: StartOptions) -> Result<u8, CliError> {
    let profiles = core.list_profiles().await?;
    let profile = profiles
        .iter()
        .find(|p| p.id == t.profile_id)
        .cloned()
        .ok_or_else(|| CliError::new(exit::NOT_FOUND, "the tunnel's SSH profile is gone"))?;
    let jump = profile
        .jump_profile_id
        .as_ref()
        .and_then(|j| profiles.iter().find(|p| &p.id == j))
        .cloned();
    let mut creds = SshCredentials::default();
    if opts.password_stdin {
        creds.password = Some(SecretString::new(prompt::stdin_line()?));
    }
    let mut events = core.events().subscribe();
    let mut state = AuthState::default();
    core.tunnels().start(&t.id, creds.clone()).await?;
    let result = async {
        loop {
            tokio::select! {
                s = next_status(&mut events, &t.id) => {
                    let s = s?;
                    match s.state {
                        TunnelState::Running => eprintln!(
                            "Tunnel {:?} running on {} — Ctrl+C to stop.",
                            t.name,
                            s.listening.unwrap_or_default()
                        ),
                        TunnelState::Reconnecting => eprintln!("SSH connection lost, reconnecting…"),
                        TunnelState::Error => {
                            let err = s.error.unwrap_or_else(|| jafari_core::ErrorPayload {
                                code: "tunnel.failed".into(),
                                message: "the tunnel failed".into(),
                                details: None,
                            });
                            on_failure(&core, &profile, jump.as_ref(), &err, &mut creds, &mut state, &opts.auth)
                                .await?;
                            core.tunnels().start(&t.id, creds.clone()).await?;
                        }
                        TunnelState::Stopped | TunnelState::Starting => {}
                    }
                }
                _ = tokio::signal::ctrl_c() => {
                    eprintln!("Stopping…");
                    return Ok(exit::OK);
                }
            }
        }
    }
    .await;
    let _ = core.tunnels().stop(&t.id).await;
    result
}

async fn next_status(
    events: &mut broadcast::Receiver<CoreEvent>,
    id: &str,
) -> Result<TunnelStatus, CliError> {
    loop {
        match events.recv().await {
            Ok(CoreEvent::TunnelChanged { status }) if status.id == id => return Ok(*status),
            Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
            Err(broadcast::error::RecvError::Closed) => {
                return Err(CliError::new(exit::FAILURE, "core stopped"));
            }
        }
    }
}

pub async fn stop(core: &Core, paths: &Paths, name: &str) -> Result<u8, CliError> {
    let t = find(core, name).await?;
    control::request(paths, &ControlRequest::TunnelStop { id: t.id.clone() }).await?;
    println!("Tunnel {:?} stopped.", t.name);
    Ok(exit::OK)
}
