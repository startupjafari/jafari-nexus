//! What to do when a connection attempt fails: trust a new host key (only
//! with the user's explicit yes, or a matching `--accept-host-key`), unlock
//! the vault, ask for a password or passphrase — or give up with an exit
//! code. Shared by `connect` and `tunnel start --foreground`.

use jafari_core::security::SecretString;
use jafari_core::session::SshCredentials;
use jafari_core::storage::{AuthMethod, SshProfile};
use jafari_core::{Core, ErrorPayload};

use crate::exit::{CliError, HOST_KEY};
use crate::prompt;

#[derive(Debug, Default)]
pub struct AuthOptions {
    /// `SHA256:…` the user expects (non-interactive trust).
    pub accept_host_key: Option<String>,
}

/// Remembers what was already tried for one connection.
#[derive(Debug, Default)]
pub struct AuthState {
    tried_master: bool,
    prompts: u32,
}

const MAX_PROMPTS: u32 = 3;

/// Handles one failure. `Ok(())` = try again with `creds`.
pub async fn on_failure(
    core: &Core,
    profile: &SshProfile,
    jump: Option<&SshProfile>,
    err: &ErrorPayload,
    creds: &mut SshCredentials,
    state: &mut AuthState,
    opts: &AuthOptions,
) -> Result<(), CliError> {
    let details = err.details.clone().unwrap_or_default();
    let via_jump = details["viaJump"].as_bool().unwrap_or(false);
    let who = if via_jump {
        jump.unwrap_or(profile)
    } else {
        profile
    };
    let interactive = prompt::interactive();
    match err.code.as_str() {
        "ssh.hostkey_unknown" => {
            let fp = details["fingerprint"].as_str().unwrap_or_default();
            let alg = details["algorithm"].as_str().unwrap_or_default();
            let token = details["token"].as_str().unwrap_or_default();
            let host = format!("{}:{}", who.host, who.port);
            let trusted = match &opts.accept_host_key {
                Some(want) if want == fp => true,
                Some(want) => {
                    return Err(CliError::new(
                        HOST_KEY,
                        format!(
                            "host key of {host} is {fp}, not the expected {want}; nothing was trusted"
                        ),
                    ));
                }
                None if interactive => {
                    eprintln!("The authenticity of host {host} can't be established.");
                    eprintln!("{alg} key fingerprint is {fp}.");
                    eprintln!("Compare it with `ssh-keygen -lf` on the server before you agree.");
                    prompt::confirm_yes("Are you sure you want to trust this key?")?
                }
                None => false,
            };
            if !trusted {
                return Err(CliError::new(
                    HOST_KEY,
                    format!(
                        "host key of {host} is not trusted ({alg} {fp}); confirm it interactively \
                         or pass --accept-host-key {fp}"
                    ),
                ));
            }
            core.trust_host_key(token).await?;
            eprintln!("Trusted {fp} for {host}.");
            Ok(())
        }
        "ssh.hostkey_changed" => {
            let fp = details["fingerprint"].as_str().unwrap_or_default();
            let expected = details["verification"]["expectedFingerprint"]
                .as_str()
                .unwrap_or("?");
            Err(CliError::new(
                HOST_KEY,
                format!(
                    "WARNING: the host key of {}:{} has CHANGED (now {fp}, trusted {expected}). \
                     Someone may be intercepting the connection. If the change is expected, \
                     remove the old key in Jafari Terminal Desktop → Known hosts.",
                    who.host, who.port
                ),
            ))
        }
        "ssh.password_required" | "ssh.auth_failed" => {
            // A password saved in a locked vault: unlock it once.
            let secrets = core.secret_status();
            if who.password_saved
                && secrets.vault_exists
                && !secrets.vault_unlocked
                && !state.tried_master
                && interactive
            {
                state.tried_master = true;
                let master = prompt::secret("Jafari Terminal vault master password: ")?;
                core.unlock_vault(SecretString::new(master)).await?;
                return Ok(());
            }
            let asks_password =
                err.code == "ssh.password_required" || who.auth_method == AuthMethod::Password;
            if !asks_password || !interactive || state.prompts >= MAX_PROMPTS {
                return Err(CliError::payload(err));
            }
            if err.code == "ssh.auth_failed" && state.prompts > 0 {
                eprintln!("Permission denied, please try again.");
            }
            state.prompts += 1;
            let p = prompt::secret(&format!("{}@{}'s password: ", who.username, who.host))?;
            let p = Some(SecretString::new(p));
            if via_jump {
                creds.jump_password = p;
            } else {
                creds.password = p;
            }
            Ok(())
        }
        "ssh.passphrase_required" | "ssh.wrong_passphrase" => {
            if !interactive || state.prompts >= MAX_PROMPTS {
                return Err(CliError::payload(err));
            }
            if err.code == "ssh.wrong_passphrase" {
                eprintln!("Wrong passphrase, please try again.");
            }
            state.prompts += 1;
            let p = prompt::secret(&format!("Passphrase for {}: ", who.key_path))?;
            let p = Some(SecretString::new(p));
            if via_jump {
                creds.jump_passphrase = p;
            } else {
                creds.passphrase = p;
            }
            Ok(())
        }
        _ => Err(CliError::payload(err)),
    }
}
