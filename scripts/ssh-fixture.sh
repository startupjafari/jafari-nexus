#!/usr/bin/env bash
# Disposable OpenSSH test bed: bastion (published on 127.0.0.1) and target
# (reachable only through the bastion), throwaway client keys and ssh-agent.
#
#   scripts/ssh-fixture.sh up     → writes target/ssh-fixture/env (source it)
#   scripts/ssh-fixture.sh down   → removes containers, network, agent, keys
#
# Host keys are generated per container start: bastion and target differ.
set -euo pipefail
cd "$(dirname "$0")/.."

DIR=target/ssh-fixture
IMAGE=nexus-test-sshd:latest
NET=nexus-test-net
BASTION=nexus-test-bastion
TARGET=nexus-test-target
PORT="${NEXUS_SSH_FIXTURE_PORT:-22230}"

down() {
  docker unpause "$BASTION" >/dev/null 2>&1 || true
  docker rm -f "$BASTION" "$TARGET" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  if [ -f "$DIR/agent.pid" ]; then kill "$(cat "$DIR/agent.pid")" 2>/dev/null || true; fi
  rm -rf "$DIR"
}

up() {
  down
  mkdir -p "$DIR"
  chmod 700 "$DIR"
  docker build -q -t "$IMAGE" tests/fixtures/openssh >/dev/null
  docker network create "$NET" >/dev/null
  docker run -d --name "$BASTION" --hostname nexus-bastion --network "$NET" -p "127.0.0.1:$PORT:22" "$IMAGE" >/dev/null
  docker run -d --name "$TARGET" --hostname nexus-target --network "$NET" "$IMAGE" >/dev/null

  ssh-keygen -q -t ed25519 -N 'nexus-test-passphrase' -C nexus-test-file -f "$DIR/id_ed25519"
  ssh-keygen -q -t ed25519 -N '' -C nexus-test-agent -f "$DIR/agent_key"
  for c in "$BASTION" "$TARGET"; do
    cat "$DIR/id_ed25519.pub" "$DIR/agent_key.pub" |
      docker exec -i "$c" sh -c 'cat > /home/tester/.ssh/authorized_keys && chown tester:tester /home/tester/.ssh/authorized_keys'
  done
  eval "$(ssh-agent -a "$PWD/$DIR/agent.sock" -s)" >/dev/null
  echo "$SSH_AGENT_PID" > "$DIR/agent.pid"
  SSH_AUTH_SOCK="$PWD/$DIR/agent.sock" ssh-add -q "$DIR/agent_key"
  rm -f "$DIR/agent_key"

  for _ in $(seq 1 100); do
    if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then break; fi
    sleep 0.1
  done
  # Wait until sshd answers with a banner (keys generated).
  for _ in $(seq 1 50); do
    if docker exec "$BASTION" sh -c 'ls /etc/ssh/ssh_host_ed25519_key.pub' >/dev/null 2>&1; then break; fi
    sleep 0.1
  done
  FPS="$(docker exec "$BASTION" sh -c 'for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done' | tr '\n' ' ')"
  cat > "$DIR/env" <<ENV
export NEXUS_SSH_ADDR_HOST=127.0.0.1
export NEXUS_SSH_ADDR_PORT=$PORT
export NEXUS_SSH_USER=tester
export NEXUS_SSH_PASSWORD=nexus-test-fixture
export NEXUS_SSH_KEY=$PWD/$DIR/id_ed25519
export NEXUS_SSH_KEY_PASSPHRASE=nexus-test-passphrase
export NEXUS_SSH_BASTION_CONTAINER=$BASTION
export NEXUS_SSH_TARGET_HOST=nexus-target
export NEXUS_SSH_BASTION_FPS="$FPS"
export SSH_AUTH_SOCK=$PWD/$DIR/agent.sock
ENV
  echo "fixture up: bastion 127.0.0.1:$PORT, env in $DIR/env"
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  *) echo "usage: $0 up|down" >&2; exit 2 ;;
esac
