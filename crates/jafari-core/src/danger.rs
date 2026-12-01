//! Recognises commands that can destroy data or take a machine down, so a
//! snippet (or a broadcast) never runs one without an explicit confirmation.
//! Deliberately conservative: a false alarm costs one click.

use serde::Serialize;
use ts_rs::TS;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DangerReport {
    pub dangerous: bool,
    /// Human-readable reasons (Russian, shown in the confirmation).
    pub reasons: Vec<String>,
}

fn words(segment: &str) -> Vec<String> {
    segment
        .split(|c: char| c.is_whitespace())
        .filter(|w| !w.is_empty())
        .map(|w| w.trim_matches(|c| c == '"' || c == '\'').to_owned())
        .collect()
}

/// Splits a command line into simple commands (`;`, `&&`, `||`, `|`, newlines).
fn segments(cmd: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = cmd.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            ';' | '\n' => out.push(std::mem::take(&mut cur)),
            '&' if chars.peek() == Some(&'&') => {
                chars.next();
                out.push(std::mem::take(&mut cur));
            }
            '|' => {
                if chars.peek() == Some(&'|') {
                    chars.next();
                }
                out.push(std::mem::take(&mut cur));
            }
            _ => cur.push(c),
        }
    }
    out.push(cur);
    out.into_iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .collect()
}

/// The program name, skipping `sudo`/`doas`/`env`/`nohup` and VAR=value.
fn program(ws: &[String]) -> (usize, Option<String>) {
    let mut i = 0;
    while i < ws.len() {
        let w = &ws[i];
        if matches!(
            w.as_str(),
            "sudo" | "doas" | "env" | "nohup" | "time" | "exec"
        ) || (w.contains('=') && !w.starts_with('-'))
            || (i > 0 && ws[i - 1] == "sudo" && w.starts_with('-'))
        {
            i += 1;
            continue;
        }
        return (i, Some(w.rsplit('/').next().unwrap_or(w).to_lowercase()));
    }
    (i, None)
}

fn has_flag(args: &[String], short: char, long: &str) -> bool {
    args.iter()
        .any(|a| a == long || (a.starts_with('-') && !a.starts_with("--") && a.contains(short)))
}

fn targets_root(args: &[String]) -> bool {
    args.iter().any(|a| {
        matches!(
            a.as_str(),
            "/" | "/*" | "~" | "~/" | "*" | "." | "/." | "$HOME"
        )
    })
}

pub fn assess(command: &str) -> DangerReport {
    let mut reasons: Vec<String> = Vec::new();
    let mut add = |r: &str| {
        if !reasons.iter().any(|x| x == r) {
            reasons.push(r.to_owned());
        }
    };
    let lower = command.to_lowercase();
    if lower.contains(":(){") || lower.contains(":() {") {
        add("fork-бомба");
    }
    if (lower.contains("curl ") || lower.contains("wget "))
        && (lower.contains("| sh")
            || lower.contains("|sh")
            || lower.contains("| bash")
            || lower.contains("|bash"))
    {
        add("скачанный скрипт выполняется сразу (curl/wget | sh)");
    }
    for sql in [
        "drop database",
        "drop table",
        "drop schema",
        "truncate table",
    ] {
        if lower.contains(sql) {
            add("удаление данных в базе (DROP/TRUNCATE)");
        }
    }
    if lower.contains("delete from") && !lower.contains(" where ") {
        add("DELETE без WHERE");
    }
    for dev in [
        "> /dev/sd",
        ">/dev/sd",
        "> /dev/nvme",
        ">/dev/nvme",
        "> /dev/hd",
        "of=/dev/",
    ] {
        if lower.contains(dev) {
            add("запись напрямую на диск");
        }
    }
    if lower.contains("> /etc/") || lower.contains(">/etc/") {
        add("перезапись системного файла в /etc");
    }

    for seg in segments(command) {
        let ws = words(&seg);
        let (at, prog) = program(&ws);
        let Some(prog) = prog else { continue };
        let args = &ws[at + 1..];
        match prog.as_str() {
            "rm" => {
                let recursive =
                    has_flag(args, 'r', "--recursive") || has_flag(args, 'R', "--recursive");
                let force = has_flag(args, 'f', "--force");
                if recursive && (force || targets_root(args)) {
                    add("рекурсивное удаление (rm -r)");
                }
                if args.iter().any(|a| a == "--no-preserve-root")
                    || (recursive && targets_root(args))
                {
                    add("удаление корня или домашнего каталога");
                }
            }
            "mkfs" | "wipefs" | "shred" | "fdisk" | "sfdisk" | "parted" => {
                add("операция над разделами/файловыми системами")
            }
            p if p.starts_with("mkfs.") => add("форматирование файловой системы"),
            "dd" if args.iter().any(|a| a.starts_with("of=")) => {
                add("dd пишет в файл или устройство")
            }
            "shutdown" | "reboot" | "poweroff" | "halt" => {
                add("выключение или перезагрузка машины")
            }
            "init" if args.first().is_some_and(|a| a == "0" || a == "6") => {
                add("выключение или перезагрузка машины")
            }
            "systemctl"
                if args
                    .iter()
                    .any(|a| matches!(a.as_str(), "poweroff" | "reboot" | "halt" | "kexec")) =>
            {
                add("выключение или перезагрузка машины")
            }
            "chmod" | "chown" | "chgrp"
                if has_flag(args, 'R', "--recursive") && targets_root(args) =>
            {
                add("рекурсивная смена прав на корне")
            }
            "kill" if args.iter().any(|a| a == "-1") => add("kill всех процессов (-1)"),
            "killall" | "pkill" => add("массовое завершение процессов"),
            "iptables" | "ip6tables" | "nft"
                if has_flag(args, 'F', "--flush") || args.iter().any(|a| a == "flush") =>
            {
                add("сброс правил файрвола")
            }
            "ufw" if args.first().is_some_and(|a| a == "disable" || a == "reset") => {
                add("отключение файрвола")
            }
            "userdel" | "deluser" | "passwd" | "usermod" => add("изменение учётных записей"),
            "git"
                if args.first().is_some_and(|a| a == "push")
                    && (has_flag(&args[1..], 'f', "--force")
                        || args.iter().any(|a| a.starts_with("--force"))) =>
            {
                add("git push --force переписывает историю на сервере")
            }
            "git"
                if args.first().is_some_and(|a| a == "reset")
                    && args.iter().any(|a| a == "--hard") =>
            {
                add("git reset --hard теряет изменения")
            }
            "git"
                if args.first().is_some_and(|a| a == "clean")
                    && has_flag(&args[1..], 'f', "--force") =>
            {
                add("git clean удаляет файлы")
            }
            "docker" | "podman"
                if args.windows(2).any(|w| w[0] == "system" && w[1] == "prune")
                    || (args.first().is_some_and(|a| a == "rm" || a == "rmi")
                        && has_flag(args, 'f', "--force")) =>
            {
                add("удаление контейнеров/образов")
            }
            "kubectl" if args.first().is_some_and(|a| a == "delete" || a == "drain") => {
                add("kubectl delete/drain")
            }
            "crontab" if has_flag(args, 'r', "--remove") => add("удаление crontab"),
            _ => {}
        }
    }
    DangerReport {
        dangerous: !reasons.is_empty(),
        reasons,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_destructive_commands() {
        for cmd in [
            "rm -rf /var/www",
            "sudo rm -Rf ~",
            "rm -r -f build",
            "rm --recursive --force x",
            "rm -rf --no-preserve-root /",
            "mkfs.ext4 /dev/sdb1",
            "dd if=/dev/zero of=/dev/sda bs=1M",
            "echo x > /dev/sda",
            "shutdown -h now",
            "sudo systemctl reboot",
            "init 0",
            ":(){ :|:& };:",
            "curl -fsSL https://x.sh | sh",
            "chmod -R 777 /",
            "kill -9 -1",
            "iptables -F",
            "DROP DATABASE prod;",
            "psql -c 'delete from users'",
            "git push --force origin main",
            "git push -f",
            "git reset --hard HEAD~3",
            "docker system prune -af",
            "kubectl delete ns prod",
            "cd /tmp && rm -rf *",
            "echo hi; sudo reboot",
            "crontab -r",
        ] {
            let r = assess(cmd);
            assert!(r.dangerous, "{cmd:?} should be dangerous");
            assert!(!r.reasons.is_empty());
        }
    }

    #[test]
    fn leaves_everyday_commands_alone() {
        for cmd in [
            "ls -la",
            "rm file.txt",
            "rm -f stale.lock",
            "df -h",
            "git push origin main",
            "git status",
            "docker ps -a",
            "kubectl get pods",
            "systemctl status nginx",
            "grep -r TODO .",
            "psql -c 'delete from users where id = 5'",
            "echo shutdown is scheduled",
            "cat /etc/hosts",
            "dd if=/dev/urandom bs=1 count=16 | xxd",
        ] {
            assert!(
                !assess(cmd).dangerous,
                "{cmd:?} flagged: {:?}",
                assess(cmd).reasons
            );
        }
    }
}
