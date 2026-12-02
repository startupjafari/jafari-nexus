#!/usr/bin/env bash
# Runs the Phase 0 prototype against two disposable OpenSSH containers
# (bastion published on 127.0.0.1, target reachable only through bastion).
# Everything it creates — containers, network, keys, agent — is removed on exit.
set -euo pipefail
cd "$(dirname "$0")"

PORT="${JAFARI_TERMINAL_PHASE0_PORT:-22220}"
IMAGE=jafari-terminal-phase0-sshd:latest
NET=jafari-terminal-phase0-net
BASTION=jafari-terminal-phase0-bastion
TARGET=jafari-terminal-phase0-target
WORK="$(mktemp -d -t jafari-terminal-phase0.XXXXXX)"
AGENT_PID=""

cleanup() {
  docker unpause "$BASTION" >/dev/null 2>&1 || true
  docker rm -f "$BASTION" "$TARGET" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  [ -n "$AGENT_PID" ] && kill "$AGENT_PID" 2>/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

echo "# toolchain: $(rustc --version) | $(docker --version)"
docker build -q -t "$IMAGE" docker/ >/dev/null
docker network create "$NET" >/dev/null
docker run -d --name "$BASTION" --hostname jafari-terminal-bastion --network "$NET" -p "127.0.0.1:$PORT:22" "$IMAGE" >/dev/null
docker run -d --name "$TARGET" --hostname jafari-terminal-target --network "$NET" "$IMAGE" >/dev/null

# Throwaway client keys: one passphrase-protected key file, one key for the agent.
ssh-keygen -q -t ed25519 -N 'phase0-passphrase' -C jafari-terminal-phase0-file -f "$WORK/id_ed25519"
ssh-keygen -q -t ed25519 -N '' -C jafari-terminal-phase0-agent -f "$WORK/agent_key"
for c in "$BASTION" "$TARGET"; do
  cat "$WORK/id_ed25519.pub" "$WORK/agent_key.pub" |
    docker exec -i "$c" sh -c 'cat > /home/tester/.ssh/authorized_keys && chown tester:tester /home/tester/.ssh/authorized_keys'
done

eval "$(ssh-agent -a "$WORK/agent.sock" -s)" >/dev/null
AGENT_PID="$SSH_AGENT_PID"
ssh-add -q "$WORK/agent_key"
rm -f "$WORK/agent_key"   # only the agent holds it now

for _ in $(seq 1 50); do
  if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then break; fi
  sleep 0.1
done

FPS="$(docker exec "$BASTION" sh -c 'for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done' | tr '\n' ' ')"

cargo build --release --quiet
BIN=target/release/jafari-terminal-phase0-core-spike
echo "# binary: $(du -h "$BIN" | cut -f1) stripped"

JAFARI_TERMINAL_WORK="$WORK" \
JAFARI_TERMINAL_SSH_ADDR="127.0.0.1:$PORT" \
JAFARI_TERMINAL_SSH_USER=tester \
JAFARI_TERMINAL_SSH_PASSWORD=jafari-terminal-phase0-fixture \
JAFARI_TERMINAL_KEY_PASSPHRASE=phase0-passphrase \
JAFARI_TERMINAL_BASTION_CONTAINER="$BASTION" \
JAFARI_TERMINAL_TARGET_HOST=jafari-terminal-target \
JAFARI_TERMINAL_BASTION_FINGERPRINTS="$FPS" \
SSH_AUTH_SOCK="$WORK/agent.sock" \
  "$BIN"
