//! Questions to the person at the terminal. Secrets are read from the
//! terminal device without echo (never from arguments, threat model T6).

use std::io::{BufRead, IsTerminal, Write};

use crate::exit::{AUTH, CliError, INTERRUPTED};

/// Someone can answer: stdin and stderr are terminals.
pub fn interactive() -> bool {
    std::io::stdin().is_terminal() && std::io::stderr().is_terminal()
}

/// A secret typed without echo.
pub fn secret(prompt: &str) -> Result<String, CliError> {
    rpassword::prompt_password(prompt).map_err(|e| {
        if e.kind() == std::io::ErrorKind::Interrupted {
            CliError::new(INTERRUPTED, "interrupted")
        } else {
            CliError::new(AUTH, format!("cannot read from the terminal: {e}"))
        }
    })
}

/// Asks until the answer is `yes` or `no` (only the full word `yes` agrees,
/// as OpenSSH does for host keys).
pub fn confirm_yes(question: &str) -> Result<bool, CliError> {
    let stdin = std::io::stdin();
    let mut line = String::new();
    loop {
        eprint!("{question} (yes/no) ");
        let _ = std::io::stderr().flush();
        line.clear();
        if stdin.lock().read_line(&mut line).unwrap_or(0) == 0 {
            return Ok(false);
        }
        match line.trim().to_ascii_lowercase().as_str() {
            "yes" => return Ok(true),
            "no" | "n" => return Ok(false),
            _ => eprintln!("Please type 'yes' or 'no'."),
        }
    }
}

/// First line of stdin (`--password-stdin`); the rest stays for the session.
pub fn stdin_line() -> Result<String, CliError> {
    let mut line = String::new();
    std::io::stdin()
        .lock()
        .read_line(&mut line)
        .map_err(|e| CliError::new(AUTH, format!("cannot read the password from stdin: {e}")))?;
    let line = line.trim_end_matches(['\r', '\n']).to_owned();
    if line.is_empty() {
        return Err(CliError::new(
            AUTH,
            "--password-stdin: stdin has no password line",
        ));
    }
    Ok(line)
}
