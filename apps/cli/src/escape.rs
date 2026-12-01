//! `~.` at the start of a line closes the connection (as in OpenSSH), so a
//! hung session can always be left. `~~` sends a literal `~`. Everything else
//! passes through untouched.

#[derive(Debug, Default)]
pub struct Escape {
    state: State,
}

#[derive(Debug, Default, PartialEq, Eq, Clone, Copy)]
enum State {
    /// At the start of a line (initially, and after Enter).
    #[default]
    LineStart,
    /// Saw `~` at the start of a line; holding it back.
    Tilde,
    Middle,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Filtered {
    /// Bytes to send to the remote side.
    Send(Vec<u8>),
    /// `~.`: disconnect. Bytes before it are still sent.
    Disconnect(Vec<u8>),
}

impl Escape {
    pub fn feed(&mut self, input: &[u8]) -> Filtered {
        let mut out = Vec::with_capacity(input.len());
        for &b in input {
            match (self.state, b) {
                (State::LineStart, b'~') => self.state = State::Tilde,
                (State::Tilde, b'.') => return Filtered::Disconnect(out),
                (State::Tilde, b'~') => {
                    out.push(b'~');
                    self.state = State::Middle;
                }
                (State::Tilde, other) => {
                    out.push(b'~');
                    out.push(other);
                    self.state = after(other);
                }
                (_, other) => {
                    out.push(other);
                    self.state = after(other);
                }
            }
        }
        Filtered::Send(out)
    }
}

fn after(b: u8) -> State {
    if b == b'\r' || b == b'\n' {
        State::LineStart
    } else {
        State::Middle
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tilde_dot_at_line_start_disconnects() {
        let mut e = Escape::default();
        assert_eq!(e.feed(b"~."), Filtered::Disconnect(vec![]));
        let mut e = Escape::default();
        assert_eq!(e.feed(b"ls\r~."), Filtered::Disconnect(b"ls\r".to_vec()));
        // Split across reads.
        let mut e = Escape::default();
        assert_eq!(e.feed(b"\r~"), Filtered::Send(b"\r".to_vec()));
        assert_eq!(e.feed(b"."), Filtered::Disconnect(vec![]));
    }

    #[test]
    fn other_tildes_pass_through() {
        let mut e = Escape::default();
        assert_eq!(e.feed(b"cd ~/x"), Filtered::Send(b"cd ~/x".to_vec()));
        let mut e = Escape::default();
        assert_eq!(e.feed(b"~/bin"), Filtered::Send(b"~/bin".to_vec()));
        let mut e = Escape::default();
        assert_eq!(e.feed(b"~~."), Filtered::Send(b"~.".to_vec()));
        let mut e = Escape::default();
        assert_eq!(e.feed(b"a~."), Filtered::Send(b"a~.".to_vec()));
    }
}
