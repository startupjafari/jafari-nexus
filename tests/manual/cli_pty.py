#!/usr/bin/env python3
"""Drives `jafari connect` inside a real pseudo-terminal (Phase 9): raw mode,
window size and resize, a remote command, `~.` and the exit code.

  tests/manual/cli_pty.py <jafari-binary> <jafari-terminal-home> <profile>

The profile must authenticate without a prompt (agent/key) and its host key
must be trusted (see crates/jafari-core/examples/seed_bench.rs)."""
import fcntl, os, pty, select, struct, sys, termios, time

binary, home, profile = sys.argv[1:4]

def winsize(fd, rows, cols):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

def read_until(fd, needle, timeout=10):
    buf = b""
    end = time.time() + timeout
    while needle.encode() not in buf:
        if time.time() > end:
            raise SystemExit(f"FAIL: timeout waiting for {needle!r}; got {buf[-400:]!r}")
        r, _, _ = select.select([fd], [], [], 0.2)
        if r:
            try:
                buf += os.read(fd, 65536)
            except OSError:
                break
    return buf

pid, fd = pty.fork()
if pid == 0:
    os.environ["JAFARI_TERMINAL_HOME"] = home
    os.environ["JAFARI_TERMINAL_NO_KEYCHAIN"] = "1"
    os.execv(binary, [binary, "connect", profile])
winsize(fd, 33, 101)
read_until(fd, "$ ")
os.write(fd, b"stty size; echo calc=$((6*7))\r")
out = read_until(fd, "calc=42")
assert b"33 101" in out, out
print("ok   window size 33x101 reached the server, command ran")
winsize(fd, 40, 120)
os.kill(pid, 28)  # SIGWINCH, as the terminal would send
time.sleep(0.5)
os.write(fd, b"stty size\r")
read_until(fd, "40 120")
print("ok   resize to 40x120 followed")
os.write(fd, b"\r~.")
read_until(fd, "Connection closed")
_, status = os.waitpid(pid, 0)
code = os.waitstatus_to_exitcode(status)
assert code == 0, code
print("ok   ~. closed the session, exit 0")
# Second run: the remote shell's status comes back.
pid, fd = pty.fork()
if pid == 0:
    os.environ["JAFARI_TERMINAL_HOME"] = home
    os.environ["JAFARI_TERMINAL_NO_KEYCHAIN"] = "1"
    os.execv(binary, [binary, "connect", profile])
read_until(fd, "$ ")
os.write(fd, b"exit 42\r")
deadline = time.time() + 10
while time.time() < deadline:
    try:
        os.read(fd, 65536)
    except OSError:
        break
_, status = os.waitpid(pid, 0)
code = os.waitstatus_to_exitcode(status)
assert code == 42, code
print("ok   remote `exit 42` → exit code 42")

# Third run: unknown host key → "yes" → password prompt without echo.
password = os.environ.get("JAFARI_TERMINAL_SSH_PASSWORD")
if password:
    pid, fd = pty.fork()
    if pid == 0:
        os.environ["JAFARI_TERMINAL_HOME"] = home
        os.environ["JAFARI_TERMINAL_NO_KEYCHAIN"] = "1"
        os.execv(binary, [binary, "connect", "bench-pw"])
    out = read_until(fd, "(yes/no)")
    assert b"SHA256:" in out, out
    os.write(fd, b"yes\r")
    read_until(fd, "password:")
    os.write(fd, password.encode() + b"\r")
    out = read_until(fd, "$ ")
    assert password.encode() not in out, "the password was echoed"
    os.write(fd, b"exit 0\r")
    _, status = os.waitpid(pid, 0)
    assert os.waitstatus_to_exitcode(status) == 0
    print("ok   host key confirmed with yes, password typed without echo, logged in")
