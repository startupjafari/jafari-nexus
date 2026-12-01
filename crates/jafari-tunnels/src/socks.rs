//! Minimal SOCKS5 server side (RFC 1928): no authentication, CONNECT only.
//! Anything else is answered with the proper error code and closed.

use std::net::{Ipv4Addr, Ipv6Addr};

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::TunnelError;

pub const REP_OK: u8 = 0x00;
pub const REP_FAILURE: u8 = 0x01;
pub const REP_HOST_UNREACHABLE: u8 = 0x04;
pub const REP_CMD_UNSUPPORTED: u8 = 0x07;
pub const REP_ATYP_UNSUPPORTED: u8 = 0x08;

/// Reads the greeting and request; returns the requested `(host, port)`.
pub async fn accept<S: AsyncRead + AsyncWrite + Unpin>(
    s: &mut S,
) -> Result<(String, u16), TunnelError> {
    let bad = |m: &str| TunnelError::Socks(m.to_owned());
    let mut head = [0u8; 2];
    s.read_exact(&mut head)
        .await
        .map_err(|_| bad("short greeting"))?;
    if head[0] != 5 {
        return Err(bad("not SOCKS5"));
    }
    let mut methods = vec![0u8; head[1] as usize];
    s.read_exact(&mut methods)
        .await
        .map_err(|_| bad("short method list"))?;
    if !methods.contains(&0x00) {
        // No acceptable method: we only offer "no authentication" on loopback.
        let _ = s.write_all(&[5, 0xff]).await;
        return Err(bad("client requires authentication"));
    }
    s.write_all(&[5, 0x00])
        .await
        .map_err(|_| bad("write failed"))?;

    let mut req = [0u8; 4];
    s.read_exact(&mut req)
        .await
        .map_err(|_| bad("short request"))?;
    if req[0] != 5 {
        return Err(bad("bad request version"));
    }
    let host = match req[3] {
        0x01 => {
            let mut a = [0u8; 4];
            s.read_exact(&mut a)
                .await
                .map_err(|_| bad("short address"))?;
            Ipv4Addr::from(a).to_string()
        }
        0x04 => {
            let mut a = [0u8; 16];
            s.read_exact(&mut a)
                .await
                .map_err(|_| bad("short address"))?;
            Ipv6Addr::from(a).to_string()
        }
        0x03 => {
            let mut len = [0u8; 1];
            s.read_exact(&mut len)
                .await
                .map_err(|_| bad("short name"))?;
            let mut name = vec![0u8; len[0] as usize];
            s.read_exact(&mut name)
                .await
                .map_err(|_| bad("short name"))?;
            let name = String::from_utf8(name).map_err(|_| bad("name is not UTF-8"))?;
            if name.is_empty() || name.chars().any(|c| c.is_control() || c.is_whitespace()) {
                reply(s, REP_FAILURE).await;
                return Err(bad("invalid host name"));
            }
            name
        }
        _ => {
            reply(s, REP_ATYP_UNSUPPORTED).await;
            return Err(bad("unsupported address type"));
        }
    };
    let mut port = [0u8; 2];
    s.read_exact(&mut port)
        .await
        .map_err(|_| bad("short port"))?;
    if req[1] != 0x01 {
        reply(s, REP_CMD_UNSUPPORTED).await;
        return Err(bad("only CONNECT is supported"));
    }
    Ok((host, u16::from_be_bytes(port)))
}

/// Sends a reply with an all-zero bound address.
pub async fn reply<S: AsyncWrite + Unpin>(s: &mut S, code: u8) {
    let _ = s.write_all(&[5, code, 0, 1, 0, 0, 0, 0, 0, 0]).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn run(input: &[u8]) -> (Result<(String, u16), TunnelError>, Vec<u8>) {
        let (mut client, mut server) = tokio::io::duplex(1024);
        client.write_all(input).await.unwrap();
        let r = accept(&mut server).await;
        drop(server);
        let mut out = Vec::new();
        let _ = client.read_to_end(&mut out).await;
        (r, out)
    }

    #[tokio::test]
    async fn connect_by_domain_ipv4_and_ipv6() {
        let (r, out) = run(&[
            5, 1, 0, 5, 1, 0, 3, 11, b'e', b'x', b'a', b'm', b'p', b'l', b'e', b'.', b'o', b'r',
            b'g', 0, 80,
        ])
        .await;
        assert_eq!(r.unwrap(), ("example.org".into(), 80));
        assert_eq!(out, [5, 0]);
        let (r, _) = run(&[5, 1, 0, 5, 1, 0, 1, 10, 0, 0, 7, 0x1f, 0x90]).await;
        assert_eq!(r.unwrap(), ("10.0.0.7".into(), 8080));
        let mut v6 = vec![5, 1, 0, 5, 1, 0, 4];
        v6.extend_from_slice(&Ipv6Addr::LOCALHOST.octets());
        v6.extend_from_slice(&[0, 22]);
        assert_eq!(run(&v6).await.0.unwrap(), ("::1".into(), 22));
    }

    #[tokio::test]
    async fn refuses_auth_only_clients_and_other_commands() {
        let (r, out) = run(&[5, 1, 2]).await;
        assert!(r.is_err());
        assert_eq!(out, [5, 0xff]);
        // BIND (0x02) → command not supported.
        let (r, out) = run(&[5, 1, 0, 5, 2, 0, 1, 1, 2, 3, 4, 0, 80]).await;
        assert!(r.is_err());
        assert_eq!(&out[2..4], [5, REP_CMD_UNSUPPORTED]);
        let (r, _) = run(&[4, 1, 0, 80]).await;
        assert!(r.is_err(), "SOCKS4 refused");
        let (r, out) = run(&[5, 1, 0, 5, 1, 0, 9]).await;
        assert!(r.is_err());
        assert_eq!(&out[2..4], [5, REP_ATYP_UNSUPPORTED]);
        let (r, _) = run(&[5, 1, 0, 5, 1, 0, 3, 3, b'a', b' ', b'b', 0, 80]).await;
        assert!(r.is_err(), "whitespace in host refused");
    }
}
