#!/usr/bin/env bash
# Runs the SSH integration tests against real OpenSSH in Docker, then cleans up.
set -euo pipefail
cd "$(dirname "$0")/.."
trap 'scripts/ssh-fixture.sh down' EXIT
scripts/ssh-fixture.sh up
# shellcheck disable=SC1091
source target/ssh-fixture/env
cargo test -p jafari-ssh --test openssh -- --test-threads=2 "$@"
