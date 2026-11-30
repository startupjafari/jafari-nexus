#!/usr/bin/env bash
# Runs the Phase 0 prototype against two disposable OpenSSH containers
# (bastion published on 127.0.0.1, target reachable only through bastion).
# Everything it creates — containers, network, keys, agent — is removed on exit.
set -euo pipefail
cd "$(dirname "$0")"

PORT="${NEXUS_PHASE0_PORT:-22220}"
IMAGE=nexus-phase0-sshd:latest
NET=nexus-phase0-net
BASTION=nexus-phase0-bastion
TARGET=nexus-phase0-target
WORK="$(mktemp -d -t nexus-phase0.XXXXXX)"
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
docker run -d --name "$BASTION" --hostname nexus-bastion --network "$NET" -p "127.0.0.1:$PORT:22" "$IMAGE" >/dev/null
docker run -d --name "$TARGET" --hostname nexus-target --network "$NET" "$IMAGE" >/dev/null

# Throwaway client keys: one passphrase-protected key file, one key for the agent.
ssh-keygen -q -t ed25519 -N 'phase0-passphrase' -C nexus-phase0-file -f "$WORK/id_ed25519"
ssh-keygen -q -t ed25519 -N '' -C nexus-phase0-agent -f "$WORK/agent_key"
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
BIN=target/release/nexus-phase0-core-spike
echo "# binary: $(du -h "$BIN" | cut -f1) stripped"

NEXUS_WORK="$WORK" \
NEXUS_SSH_ADDR="127.0.0.1:$PORT" \
NEXUS_SSH_USER=tester \
NEXUS_SSH_PASSWORD=nexus-phase0-fixture \
NEXUS_KEY_PASSPHRASE=phase0-passphrase \
NEXUS_BASTION_CONTAINER="$BASTION" \
NEXUS_TARGET_HOST=nexus-target \
NEXUS_BASTION_FINGERPRINTS="$FPS" \
SSH_AUTH_SOCK="$WORK/agent.sock" \
  "$BIN"
