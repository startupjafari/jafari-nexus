//! SSH / SFTP / forwarding checks against the disposable OpenSSH containers.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, anyhow, bail};
use russh::client::{self, ChannelOpenHandle, Handle, Msg, Session};
use russh::keys::agent::client::AgentClient;
use russh::keys::{HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate, load_secret_key};
use russh::{Channel, ChannelMsg};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;

use crate::{Env, Outcome, Report, rss_kib};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const STEP: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq)]
enum HostKeyVerdict {
    Trusted,
    Unknown,
    Changed,
}

#[derive(Clone, Debug)]
struct Seen {
    fingerprint: String,
    algorithm: String,
    verdict: HostKeyVerdict,
}

type ForwardedTx = mpsc::UnboundedSender<Channel<Msg>>;
type Shared<T> = Arc<Mutex<Option<T>>>;

/// Minimal client handler. The real product will check against a host-key
/// store (SQLite + imported known_hosts); here a single pinned fingerprint
/// stands in for that store.
struct Client {
    pinned: Option<String>,
    seen: Shared<Seen>,
    negotiated: Shared<String>,
    forwarded: Option<ForwardedTx>,
}

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        // Host certificates are out of scope for the prototype: never trusted.
        let PublicKeyOrCertificate::PublicKey { key, .. } = key else {
            return Ok(false);
        };
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        let verdict = match &self.pinned {
            None => HostKeyVerdict::Unknown,
            Some(p) if *p == fingerprint => HostKeyVerdict::Trusted,
            Some(_) => HostKeyVerdict::Changed,
        };
        *self.seen.lock().unwrap() = Some(Seen {
            fingerprint,
            algorithm: key.algorithm().to_string(),
            verdict,
        });
        Ok(verdict == HostKeyVerdict::Trusted)
    }

    async fn kex_done(
        &mut self,
        _shared_secret: Option<&[u8]>,
        names: &russh::Names,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        *self.negotiated.lock().unwrap() = Some(format!(
            "kex={:?} hostkey={} cipher={:?} mac={:?}",
            names.kex, names.key, names.cipher, names.client_mac
        ));
        Ok(())
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: Channel<Msg>,
        _connected_address: &str,
        _connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        // Only accept forwarded connections when a forward was requested.
        if let Some(tx) = &self.forwarded {
            reply.accept().await;
            let _ = tx.send(channel);
        }
        Ok(())
    }
}

fn config(keepalive: Option<Duration>) -> Arc<client::Config> {
    Arc::new(client::Config {
        keepalive_interval: keepalive,
        keepalive_max: 3,
        ..Default::default()
    })
}

struct Attempt {
    result: anyhow::Result<Handle<Client>>,
    seen: Option<Seen>,
    negotiated: Option<String>,
}

fn handler(
    pinned: Option<&str>,
    forwarded: Option<ForwardedTx>,
) -> (Client, Shared<Seen>, Shared<String>) {
    let seen = Arc::new(Mutex::new(None));
    let negotiated = Arc::new(Mutex::new(None));
    let client = Client {
        pinned: pinned.map(str::to_owned),
        seen: seen.clone(),
        negotiated: negotiated.clone(),
        forwarded,
    };
    (client, seen, negotiated)
}

async fn connect(
    addr: &str,
    pinned: Option<&str>,
    cfg: Arc<client::Config>,
    forwarded: Option<ForwardedTx>,
    limit: Duration,
) -> Attempt {
    let (client, seen, negotiated) = handler(pinned, forwarded);
    let result = match tokio::time::timeout(limit, client::connect(cfg, addr, client)).await {
        Ok(r) => r.map_err(anyhow::Error::from),
        Err(_) => Err(anyhow!("connect timed out after {limit:?}")),
    };
    let seen = seen.lock().unwrap().clone();
    let negotiated = negotiated.lock().unwrap().clone();
    Attempt {
        result,
        seen,
        negotiated,
    }
}

async fn connect_over<S>(stream: S, pinned: Option<&str>) -> Attempt
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (client, seen, negotiated) = handler(pinned, None);
    let result = match tokio::time::timeout(
        CONNECT_TIMEOUT,
        client::connect_stream(config(None), stream, client),
    )
    .await
    {
        Ok(r) => r.map_err(anyhow::Error::from),
        Err(_) => Err(anyhow!("connect over stream timed out")),
    };
    let seen = seen.lock().unwrap().clone();
    let negotiated = negotiated.lock().unwrap().clone();
    Attempt {
        result,
        seen,
        negotiated,
    }
}

async fn login(
    env: &Env,
    fp: &str,
    cfg: Arc<client::Config>,
    forwarded: Option<ForwardedTx>,
) -> anyhow::Result<Handle<Client>> {
    let mut h = connect(&env.addr, Some(fp), cfg, forwarded, CONNECT_TIMEOUT)
        .await
        .result?;
    if !h
        .authenticate_password(&env.user, &env.password)
        .await?
        .success()
    {
        bail!("password authentication rejected");
    }
    Ok(h)
}

async fn exec(h: &Handle<Client>, cmd: &str) -> anyhow::Result<(String, Option<u32>)> {
    let mut ch = h.channel_open_session().await?;
    ch.exec(true, cmd).await?;
    let mut out = Vec::new();
    let mut code = None;
    while let Some(msg) = ch.wait().await {
        match msg {
            ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                out.extend_from_slice(&data)
            }
            ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
            _ => {}
        }
    }
    Ok((String::from_utf8_lossy(&out).into_owned(), code))
}

async fn read_until(
    ch: &mut Channel<Msg>,
    buf: &mut Vec<u8>,
    needle: &str,
    limit: Duration,
) -> anyhow::Result<()> {
    let deadline = Instant::now() + limit;
    loop {
        if String::from_utf8_lossy(buf).contains(needle) {
            return Ok(());
        }
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, ch.wait()).await {
            Ok(Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. })) => {
                buf.extend_from_slice(&data)
            }
            Ok(Some(_)) => {}
            Ok(None) => bail!("channel closed before {needle:?}"),
            Err(_) => bail!("timeout waiting for {needle:?}, tail: {:?}", tail(buf)),
        }
    }
}

fn tail(buf: &[u8]) -> String {
    let s = String::from_utf8_lossy(buf);
    s.chars()
        .rev()
        .take(160)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect()
}

fn docker(args: &[&str]) -> anyhow::Result<()> {
    let out = std::process::Command::new("docker").args(args).output()?;
    if !out.status.success() {
        bail!(
            "docker {args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    Ok(())
}

/// Unpauses the container even if the check bails out midway.
struct Unpause<'a>(&'a str);
impl Drop for Unpause<'_> {
    fn drop(&mut self) {
        let _ = std::process::Command::new("docker")
            .args(["unpause", self.0])
            .output();
    }
}

/// Deterministic, incompressible test data without holding it all in RAM.
struct Xorshift(u64);
impl Xorshift {
    fn fill(&mut self, buf: &mut [u8]) {
        for chunk in buf.chunks_mut(8) {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            chunk.copy_from_slice(&self.0.to_le_bytes()[..chunk.len()]);
        }
    }
}

pub async fn run(env: &Env, r: &mut Report) {
    let mut fp = String::new();

    // ---- host key verification ------------------------------------------------
    r.check("hostkey.unknown_rejected", STEP, async || {
        let a = connect(&env.addr, None, config(None), None, CONNECT_TIMEOUT).await;
        match (&a.result, &a.seen) {
            (Err(e), Some(s)) if s.verdict == HostKeyVerdict::Unknown => {
                fp = s.fingerprint.clone();
                Ok(Outcome::pass(format!(
                    "refused ({e}); server presented {} {}",
                    s.algorithm, s.fingerprint
                )))
            }
            (Ok(_), _) => Ok(Outcome::fail("connected although no key was trusted")),
            (Err(e), s) => Ok(Outcome::fail(format!("unexpected: {e:#}, seen={s:?}"))),
        }
    })
    .await;

    r.check("hostkey.fingerprint_matches_openssh", STEP, async || {
        // OpenSSH prints "256 SHA256:... comment (ED25519)"; ours must be the same string.
        if !fp.is_empty() && env.bastion_fingerprints.split_whitespace().any(|w| w == fp) {
            Ok(Outcome::pass(
                "SHA256 fingerprint identical to `ssh-keygen -lf` output",
            ))
        } else {
            Ok(Outcome::fail(format!(
                "{fp} not in: {}",
                env.bastion_fingerprints
            )))
        }
    })
    .await;

    r.check("hostkey.changed_rejected", STEP, async || {
        let bogus = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        let a = connect(&env.addr, Some(bogus), config(None), None, CONNECT_TIMEOUT).await;
        match (&a.result, a.seen.map(|s| s.verdict)) {
            (Err(_), Some(HostKeyVerdict::Changed)) => Ok(Outcome::pass(
                "mismatching pinned key → refused, reported as Changed (not Unknown)",
            )),
            (res, v) => Ok(Outcome::fail(format!("ok={} verdict={v:?}", res.is_ok()))),
        }
    })
    .await;

    r.check("hostkey.pinned_accepted", STEP, async || {
        let a = connect(&env.addr, Some(&fp), config(None), None, CONNECT_TIMEOUT).await;
        let h = a.result?;
        h.disconnect(russh::Disconnect::ByApplication, "", "en")
            .await?;
        Ok(Outcome::pass(format!(
            "negotiated {}",
            a.negotiated.unwrap_or_default()
        )))
    })
    .await;

    // ---- authentication -------------------------------------------------------
    r.check("auth.password_ok", STEP, async || {
        login(env, &fp, config(None), None).await?;
        Ok(Outcome::pass("password accepted"))
    })
    .await;

    r.check("auth.password_wrong_rejected", STEP, async || {
        let mut h = connect(&env.addr, Some(&fp), config(None), None, CONNECT_TIMEOUT)
            .await
            .result?;
        let res = h
            .authenticate_password(&env.user, "definitely-wrong")
            .await?;
        if res.success() {
            return Ok(Outcome::fail("wrong password accepted"));
        }
        // The same connection must stay usable for a second attempt.
        let retry = h.authenticate_password(&env.user, &env.password).await?;
        Ok(if retry.success() {
            Outcome::pass("rejected; retry on the same connection succeeded")
        } else {
            Outcome::fail("retry with correct password failed")
        })
    })
    .await;

    r.check("auth.key_with_passphrase", STEP, async || {
        let key = load_secret_key(env.work.join("id_ed25519"), Some(&env.key_passphrase))?;
        let mut h = connect(&env.addr, Some(&fp), config(None), None, CONNECT_TIMEOUT)
            .await
            .result?;
        let res = h
            .authenticate_publickey(&env.user, PrivateKeyWithHashAlg::new(Arc::new(key), None))
            .await?;
        Ok(if res.success() {
            Outcome::pass("encrypted ed25519 key decrypted and accepted")
        } else {
            Outcome::fail("key rejected")
        })
    })
    .await;

    r.check(
        "auth.key_wrong_passphrase_rejected",
        STEP,
        async || match load_secret_key(env.work.join("id_ed25519"), Some("wrong-passphrase")) {
            Err(e) => Ok(Outcome::pass(format!("decrypt refused locally: {e}"))),
            Ok(_) => Ok(Outcome::fail("key decrypted with a wrong passphrase")),
        },
    )
    .await;

    r.check("auth.agent", STEP, async || {
        let mut agent = AgentClient::connect_env().await.context("SSH_AUTH_SOCK")?;
        let ids = agent.request_identities().await?;
        let mut h = connect(&env.addr, Some(&fp), config(None), None, CONNECT_TIMEOUT)
            .await
            .result?;
        for id in &ids {
            let key = id.public_key().into_owned();
            if h.authenticate_publickey_with(&env.user, key, None, &mut agent)
                .await?
                .success()
            {
                return Ok(Outcome::pass(format!(
                    "signed by agent ({} identities offered)",
                    ids.len()
                )));
            }
        }
        Ok(Outcome::fail(format!(
            "none of {} agent identities accepted",
            ids.len()
        )))
    })
    .await;

    // ---- interactive shell / exec ---------------------------------------------
    r.check("shell.pty_unicode_resize", STEP, async || {
        let h = login(env, &fp, config(None), None).await?;
        let mut ch = h.channel_open_session().await?;
        ch.request_pty(true, "xterm-256color", 80, 24, 0, 0, &[])
            .await?;
        ch.request_shell(true).await?;
        let mut buf = Vec::new();
        ch.data_bytes("echo M1:$TERM:$(stty size)\n").await?;
        read_until(
            &mut ch,
            &mut buf,
            "M1:xterm-256color:24 80",
            Duration::from_secs(5),
        )
        .await?;
        ch.data_bytes("printf 'M2:%s\\n' 'мир héllo 🚀'\n").await?;
        read_until(&mut ch, &mut buf, "M2:мир héllo 🚀", Duration::from_secs(5)).await?;
        ch.window_change(132, 43, 0, 0).await?;
        ch.data_bytes("echo M3:$(stty size)\n").await?;
        read_until(&mut ch, &mut buf, "M3:43 132", Duration::from_secs(5)).await?;
        // Ctrl+C must interrupt a foreground job on the remote PTY.
        ch.data_bytes("sleep 30\n").await?;
        tokio::time::sleep(Duration::from_millis(300)).await;
        ch.data_bytes(&b"\x03"[..]).await?;
        ch.data_bytes("echo M4:after-ctrl-c\n").await?;
        read_until(
            &mut ch,
            &mut buf,
            "M4:after-ctrl-c\r\n",
            Duration::from_secs(5),
        )
        .await?;
        ch.data_bytes("exit\n").await?;
        let mut code = None;
        while let Some(m) = ch.wait().await {
            if let ChannelMsg::ExitStatus { exit_status } = m {
                code = Some(exit_status);
            }
        }
        Ok(Outcome::pass(format!(
            "TERM+size, UTF-8 round trip, resize 132x43, Ctrl+C, exit status {code:?}"
        )))
    })
    .await;

    r.check("exec.exit_status", STEP, async || {
        let h = login(env, &fp, config(None), None).await?;
        let (out, code) = exec(&h, "uname -s; echo err >&2; exit 3").await?;
        Ok(
            if code == Some(3) && out.contains("Linux") && out.contains("err") {
                Outcome::pass("stdout+stderr captured, exit status 3")
            } else {
                Outcome::fail(format!("code={code:?} out={out:?}"))
            },
        )
    })
    .await;

    // ---- SFTP -----------------------------------------------------------------
    r.check("sftp.stream_64MiB_unicode", Duration::from_secs(300), async || {
        const SIZE: usize = 64 << 20;
        const CHUNK: usize = 256 << 10;
        let h = login(env, &fp, config(None), None).await?;
        let ch = h.channel_open_session().await?;
        ch.request_subsystem(true, "sftp").await?;
        let sftp = russh_sftp::client::SftpSession::new(ch.into_stream()).await?;
        let path = "/home/tester/jafari-terminal-тест-🚀.bin";
        let (_, hwm_before) = rss_kib();

        let mut rng = Xorshift(0x9e37_79b9_7f4a_7c15);
        let mut chunk = vec![0u8; CHUNK];
        let mut sent_hash = Sha256::new();
        let t = Instant::now();
        let mut f = sftp.create(path).await?;
        for _ in 0..SIZE / CHUNK {
            rng.fill(&mut chunk);
            sent_hash.update(&chunk);
            f.write_all(&chunk).await?;
        }
        f.shutdown().await?;
        let up = t.elapsed();

        let meta = sftp.metadata(path).await?;
        let listed = sftp.read_dir("/home/tester").await?.any(|e| e.file_name() == "jafari-terminal-тест-🚀.bin");

        let t = Instant::now();
        let mut f = sftp.open(path).await?;
        let mut got_hash = Sha256::new();
        let mut total = 0usize;
        loop {
            let n = f.read(&mut chunk).await?;
            if n == 0 {
                break;
            }
            got_hash.update(&chunk[..n]);
            total += n;
        }
        let down = t.elapsed();
        let (_, hwm_after) = rss_kib();

        sftp.rename(path, "/home/tester/renamed.bin").await?;
        sftp.remove_file("/home/tester/renamed.bin").await?;
        let missing = sftp.open("/home/tester/does-not-exist").await.is_err();
        let forbidden = sftp.create("/etc/jafari-terminal-forbidden").await.is_err();

        let mib = SIZE as f64 / (1 << 20) as f64;
        let same = sent_hash.finalize() == got_hash.finalize();
        let detail = format!(
            "up {:.0} MiB/s, down {:.0} MiB/s, size={:?}, listed={listed}, sha256 equal={same}, peak RSS +{} KiB, missing→err={missing}, /etc→err={forbidden}",
            mib / up.as_secs_f64(),
            mib / down.as_secs_f64(),
            meta.size,
            hwm_after.saturating_sub(hwm_before),
        );
        Ok(if same && total == SIZE && listed && missing && forbidden && meta.size == Some(SIZE as u64) {
            Outcome::pass(detail)
        } else {
            Outcome::fail(detail)
        })
    })
    .await;

    // ---- port forwarding ------------------------------------------------------
    r.check("fwd.local_direct_tcpip", STEP, async || {
        let h = Arc::new(login(env, &fp, config(None), None).await?);
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let laddr = listener.local_addr()?;
        let h2 = h.clone();
        let pump = tokio::spawn(async move {
            let (mut sock, peer) = listener.accept().await?;
            let ch = h2
                .channel_open_direct_tcpip(
                    "127.0.0.1",
                    22,
                    peer.ip().to_string(),
                    u32::from(peer.port()),
                )
                .await?;
            let mut stream = ch.into_stream();
            let _ = tokio::io::copy_bidirectional(&mut sock, &mut stream).await;
            anyhow::Ok(())
        });
        let mut c = TcpStream::connect(laddr).await?;
        let mut buf = [0u8; 64];
        let n = c.read(&mut buf).await?;
        let banner = String::from_utf8_lossy(&buf[..n]).trim().to_string();
        drop(c);
        let _ = tokio::time::timeout(Duration::from_secs(5), pump).await;
        // The listener lived inside the pump task; the port must be free now.
        let released = TcpStream::connect(laddr).await.is_err();
        Ok(if banner.starts_with("SSH-2.0-OpenSSH") && released {
            Outcome::pass(format!(
                "{laddr} → bastion:22 returned {banner:?}; port released after stop"
            ))
        } else {
            Outcome::fail(format!("banner={banner:?} released={released}"))
        })
    })
    .await;

    r.check("fwd.remote_tcpip_forward", STEP, async || {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let h = login(env, &fp, config(None), Some(tx)).await?;
        let port = h.tcpip_forward("127.0.0.1", 0).await?;
        let reader = tokio::spawn(async move {
            let ch = rx
                .recv()
                .await
                .ok_or_else(|| anyhow!("no forwarded channel"))?;
            let mut s = ch.into_stream();
            let mut buf = Vec::new();
            let mut tmp = [0u8; 256];
            while !String::from_utf8_lossy(&buf).contains("ping-jafari-terminal") {
                let n = s.read(&mut tmp).await?;
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
            }
            anyhow::Ok(String::from_utf8_lossy(&buf).into_owned())
        });
        exec(&h, &format!("echo ping-jafari-terminal | nc -w 1 127.0.0.1 {port}")).await?;
        let got = tokio::time::timeout(Duration::from_secs(5), reader).await??;
        h.cancel_tcpip_forward("127.0.0.1", port).await?;
        let (_, still_listening) = exec(&h, &format!("nc -z -w 1 127.0.0.1 {port}")).await?;
        Ok(
            if got?.contains("ping-jafari-terminal") && still_listening != Some(0) {
                Outcome::pass(format!(
                    "server port {port} → client; listener gone after cancel"
                ))
            } else {
                Outcome::fail(format!(
                    "cancelled port still accepts (nc exit {still_listening:?})"
                ))
            },
        )
    })
    .await;

    // ---- jump host ------------------------------------------------------------
    r.check("jump.via_bastion", STEP, async || {
        let bastion = login(env, &fp, config(None), None).await?;
        let first = bastion.channel_open_direct_tcpip(&env.target_host, 22, "127.0.0.1", 0).await?;
        let a = connect_over(first.into_stream(), None).await;
        let target_fp = match (&a.result, a.seen) {
            (Err(_), Some(s)) if s.verdict == HostKeyVerdict::Unknown => s.fingerprint,
            _ => bail!("target key was not verified separately"),
        };
        if target_fp == fp {
            bail!("fixture problem: bastion and target share a host key");
        }
        // Trusting the bastion must not imply trusting what sits behind it.
        let spoof = bastion.channel_open_direct_tcpip(&env.target_host, 22, "127.0.0.1", 0).await?;
        let a = connect_over(spoof.into_stream(), Some(&fp)).await;
        if a.result.is_ok() || a.seen.map(|s| s.verdict) != Some(HostKeyVerdict::Changed) {
            bail!("target accepted with the bastion's pinned key");
        }
        let second = bastion.channel_open_direct_tcpip(&env.target_host, 22, "127.0.0.1", 0).await?;
        let mut target = connect_over(second.into_stream(), Some(&target_fp)).await.result?;
        if !target.authenticate_password(&env.user, &env.password).await?.success() {
            bail!("target auth failed");
        }
        let (out, _) = exec(&target, "hostname").await?;
        Ok(if out.trim() == env.target_host {
            Outcome::pass(format!(
                "target key verified on its own ({target_fp}); bastion's key pinned for target → refused; hostname={}",
                out.trim()
            ))
        } else {
            Outcome::fail(format!("hostname={out:?}"))
        })
    })
    .await;

    // ---- failures, keep-alive, reconnect ---------------------------------------
    r.check("net.refused_fast", STEP, async || {
        let t = Instant::now();
        let a = connect("127.0.0.1:1", None, config(None), None, CONNECT_TIMEOUT).await;
        Ok(match a.result {
            Err(e) => Outcome::pass(format!("{e} after {:?}", t.elapsed())),
            Ok(_) => Outcome::fail("connected to a closed port?"),
        })
    })
    .await;

    r.check("net.handshake_timeout_tarpit", STEP, async || {
        // TCP accepts, but no SSH banner ever arrives: the hang a real client must bound.
        let tarpit = TcpListener::bind("127.0.0.1:0").await?;
        let addr = tarpit.local_addr()?.to_string();
        let hold = tokio::spawn(async move {
            let conn = tarpit.accept().await;
            tokio::time::sleep(Duration::from_secs(30)).await;
            drop(conn);
        });
        let t = Instant::now();
        let a = connect(&addr, None, config(None), None, Duration::from_secs(3)).await;
        hold.abort();
        let took = t.elapsed();
        Ok(match a.result {
            Err(e) if took < Duration::from_secs(4) => {
                Outcome::pass(format!("{e} after {took:.1?}"))
            }
            Err(e) => Outcome::fail(format!("{e}, but only after {took:?}")),
            Ok(_) => Outcome::fail("handshake with a tarpit succeeded?"),
        })
    })
    .await;

    r.check("net.drop_detect_then_reconnect", STEP, async || {
        let cfg = config(Some(Duration::from_secs(1)));
        let h = login(env, &fp, cfg.clone(), None).await?;
        let _shell = h.channel_open_session().await?;
        docker(&["pause", &env.bastion_container])?;
        let guard = Unpause(&env.bastion_container);
        let t = Instant::now();
        while !h.is_closed() {
            if t.elapsed() > Duration::from_secs(20) {
                bail!("dead connection not detected within 20 s");
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let detected = t.elapsed();
        drop(guard);
        let t = Instant::now();
        let mut delay = Duration::from_millis(250);
        let mut attempts = 0;
        loop {
            attempts += 1;
            match login(env, &fp, cfg.clone(), None).await {
                Ok(_) => break,
                Err(e) if t.elapsed() < Duration::from_secs(15) => {
                    let _ = e;
                    tokio::time::sleep(delay).await;
                    delay = (delay * 2).min(Duration::from_secs(2));
                }
                Err(e) => return Err(e.context("reconnect gave up")),
            }
        }
        Ok(Outcome::pass(format!(
            "keep-alive (1 s × 3) detected dead peer after {detected:.1?}; reconnected in {:.1?} ({attempts} attempt(s))",
            t.elapsed()
        )))
    })
    .await;

    // ---- resource footprint (indicative, core only, no UI) ---------------------
    r.check("scale.rss_per_session", Duration::from_secs(180), async || {
        let (base, _) = rss_kib();
        let mut sessions = Vec::new();
        let mut marks = Vec::new();
        let t = Instant::now();
        for n in 1..=30 {
            let h = login(env, &fp, config(Some(Duration::from_secs(30))), None).await?;
            let ch = h.channel_open_session().await?;
            ch.request_pty(true, "xterm-256color", 120, 40, 0, 0, &[]).await?;
            ch.request_shell(true).await?;
            sessions.push((h, ch));
            if matches!(n, 1 | 5 | 10 | 30) {
                marks.push(format!("{n}: +{} KiB", rss_kib().0.saturating_sub(base)));
            }
        }
        let per_login = t.elapsed() / 30;
        for (h, ch) in sessions.drain(..) {
            let _ = ch.close().await;
            let _ = h.disconnect(russh::Disconnect::ByApplication, "", "en").await;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
        Ok(Outcome::info(format!(
            "RSS over baseline {base} KiB with N live PTY shells — {}; after close: +{} KiB; avg connect+auth+pty {per_login:.0?}",
            marks.join(", "),
            rss_kib().0.saturating_sub(base)
        )))
    })
    .await;
}
