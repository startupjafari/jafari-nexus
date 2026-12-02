//! Reading hosts out of an OpenSSH client config (`~/.ssh/config`) to import
//! them as profiles. Only what a profile can hold is read: `HostName`, `Port`,
//! `User`, the first `IdentityFile`, `ProxyJump` (kept as a note). Options
//! apply as ssh applies them — from every `Host` block whose patterns match,
//! the first value wins. Wildcard and negated patterns are defaults, not
//! hosts; `Match` blocks and `Include` are skipped.

use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;
use ts_rs::TS;

/// Result of importing an OpenSSH client config.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SshConfigImport {
    pub path: String,
    pub added: u32,
    pub skipped: u32,
}

/// One concrete host of the config, options resolved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfigHost {
    /// The `Host` alias: the profile's name.
    pub alias: String,
    pub host: String,
    pub port: u16,
    pub user: Option<String>,
    /// Absolute when it started with `~/` and `home` was known.
    pub identity: Option<String>,
    pub proxy_jump: Option<String>,
}

struct Block {
    patterns: Vec<String>,
    options: Vec<(String, String)>,
}

/// `Keyword value`, `Keyword=value` or `Keyword = value`; quotes around the value dropped.
fn split(line: &str) -> Option<(String, String)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let end = line
        .find(|c: char| c.is_whitespace() || c == '=')
        .unwrap_or(line.len());
    let key = line[..end].to_ascii_lowercase();
    let rest = line[end..].trim_start();
    let rest = rest.strip_prefix('=').unwrap_or(rest).trim();
    let value = rest
        .strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .unwrap_or(rest);
    Some((key, value.to_owned()))
}

/// ssh's pattern language: `*` any run, `?` one character.
fn glob(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0, 0);
    let (mut star, mut mark) = (None, 0);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi].eq_ignore_ascii_case(&t[ti])) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ti;
            pi += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Whether a `Host` line's patterns select `alias` (a negated match vetoes).
fn selects(patterns: &[String], alias: &str) -> bool {
    let mut hit = false;
    for p in patterns {
        if let Some(neg) = p.strip_prefix('!') {
            if glob(neg, alias) {
                return false;
            }
        } else if glob(p, alias) {
            hit = true;
        }
    }
    hit
}

fn concrete(pattern: &str) -> bool {
    !pattern.is_empty() && !pattern.contains(['*', '?', '!'])
}

fn expand_home(path: &str, home: Option<&Path>) -> String {
    let rest = path
        .strip_prefix("~/")
        .or_else(|| path.strip_prefix("%d/"))
        .or_else(|| path.strip_prefix("~\\"));
    match (rest, home) {
        (Some(rest), Some(home)) => home.join(rest).display().to_string(),
        _ => path.to_owned(),
    }
}

/// A key path a profile can hold: absolute once `~`/`%d` are expanded. Other
/// tokens (`%h`, `%r`, …) or a relative path cannot be resolved here, so the
/// host is imported without a key (password) instead of being skipped.
fn identity_file(path: &str, home: Option<&Path>) -> Option<String> {
    let p = expand_home(path.trim_matches('"'), home);
    (Path::new(&p).is_absolute() && !p.contains('%')).then_some(p)
}

/// The concrete hosts of `text`, in file order, each once.
pub fn parse(text: &str, home: Option<&Path>) -> Vec<ConfigHost> {
    // Options before the first `Host` apply to every host.
    let mut blocks = vec![Block {
        patterns: vec!["*".into()],
        options: Vec::new(),
    }];
    let mut in_match = false;
    for line in text.lines() {
        let Some((key, value)) = split(line) else {
            continue;
        };
        match key.as_str() {
            "host" => {
                in_match = false;
                blocks.push(Block {
                    patterns: value.split_whitespace().map(str::to_owned).collect(),
                    options: Vec::new(),
                });
            }
            "match" => in_match = true,
            _ if in_match => {}
            _ => {
                if let Some(b) = blocks.last_mut() {
                    b.options.push((key, value));
                }
            }
        }
    }

    let mut aliases: Vec<String> = Vec::new();
    for b in &blocks[1..] {
        for p in &b.patterns {
            if concrete(p) && !aliases.iter().any(|a| a.eq_ignore_ascii_case(p)) {
                aliases.push(p.clone());
            }
        }
    }

    aliases
        .into_iter()
        .map(|alias| {
            let mut opts: HashMap<&str, &str> = HashMap::new();
            for b in blocks.iter().filter(|b| selects(&b.patterns, &alias)) {
                for (k, v) in &b.options {
                    opts.entry(k.as_str()).or_insert(v.as_str());
                }
            }
            let host = opts
                .get("hostname")
                .map(|h| h.replace("%h", &alias))
                .unwrap_or_else(|| alias.clone());
            ConfigHost {
                port: opts.get("port").and_then(|p| p.parse().ok()).unwrap_or(22),
                user: opts.get("user").map(|u| (*u).to_owned()),
                identity: opts
                    .get("identityfile")
                    .and_then(|f| identity_file(f, home)),
                proxy_jump: opts
                    .get("proxyjump")
                    .filter(|j| !j.eq_ignore_ascii_case("none"))
                    .map(|j| (*j).to_owned()),
                host,
                alias,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: &str = r#"
# defaults
ServerAliveInterval 30

Host web prod-web
    HostName 10.0.0.5
    User deploy
    Port 2222
    IdentityFile ~/.ssh/deploy_ed25519

Host db
    HostName=db.internal
    ProxyJump web

Match host *.corp
    User nobody

Host *.example.com !secret.example.com
    User admin

Host *
    User fallback
    IdentityFile ~/.ssh/id_ed25519
"#;

    #[test]
    fn concrete_hosts_with_resolved_options() {
        let home = Path::new(if cfg!(windows) {
            "C:\\Users\\u"
        } else {
            "/home/u"
        });
        let hosts = parse(CONFIG, Some(home));
        let names: Vec<_> = hosts.iter().map(|h| h.alias.as_str()).collect();
        assert_eq!(names, ["web", "prod-web", "db"]);

        let web = &hosts[0];
        assert_eq!(web.host, "10.0.0.5");
        assert_eq!(web.port, 2222);
        assert_eq!(web.user.as_deref(), Some("deploy"));
        assert_eq!(
            web.identity.as_deref(),
            Some(home.join(".ssh/deploy_ed25519").to_str().unwrap())
        );

        let db = &hosts[2];
        assert_eq!(db.host, "db.internal");
        assert_eq!(db.port, 22);
        // From `Host *`: the first value wins, later blocks fill what is missing.
        assert_eq!(db.user.as_deref(), Some("fallback"));
        assert_eq!(db.proxy_jump.as_deref(), Some("web"));
    }

    #[test]
    fn identity_files_are_expanded_or_dropped() {
        let home = Path::new(if cfg!(windows) {
            "C:\\Users\\u"
        } else {
            "/home/u"
        });
        let at = |rest: &str| home.join(rest).display().to_string();
        assert_eq!(identity_file("~/.ssh/a", Some(home)), Some(at(".ssh/a")));
        assert_eq!(identity_file("%d/.ssh/b", Some(home)), Some(at(".ssh/b")));
        assert_eq!(
            identity_file("\"~/.ssh/c\"", Some(home)),
            Some(at(".ssh/c"))
        );
        // Relative, per-host tokens or no known home: imported without a key.
        assert_eq!(identity_file("id_rsa", Some(home)), None);
        assert_eq!(identity_file("~/.ssh/%h.key", Some(home)), None);
        assert_eq!(identity_file("~/.ssh/a", None), None);
        let hosts = parse(
            "Host rel\n  User u\n  IdentityFile keys/id\n",
            Some(Path::new("/home/u")),
        );
        assert_eq!(hosts[0].identity, None);
    }

    #[test]
    fn patterns() {
        assert!(glob("*.example.com", "a.example.com"));
        assert!(glob("db?", "db1"));
        assert!(!glob("db?", "db12"));
        assert!(selects(&["*.example.com".into()], "x.example.com"));
        assert!(!selects(
            &["*.example.com".into(), "!secret.example.com".into()],
            "secret.example.com"
        ));
    }

    #[test]
    fn empty_and_comment_only_configs_have_no_hosts() {
        assert!(parse("", None).is_empty());
        assert!(parse("# nothing\n\nHost *\n  User x\n", None).is_empty());
    }
}
