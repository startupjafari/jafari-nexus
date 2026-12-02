#!/usr/bin/env bash
# Builds installers for the current OS (Phase 10). Nothing is uploaded.
#
#   scripts/build-release.sh [bundle,…]     e.g. deb,appimage  (default: all for this OS)
#
# 1. checks that every version number agrees (scripts/version.mjs check)
# 2. builds the CLI and places it where Tauri expects a sidecar
#    (binaries/jafari-<target-triple>[.exe]) — installers ship both binaries
# 3. `tauri build` with tauri.release.conf.json merged over tauri.conf.json
# Output: target/release/bundle/<format>/
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/version.mjs check
TRIPLE="$(rustc -vV | sed -n 's/^host: //p')"
EXT=""; case "$TRIPLE" in *windows*) EXT=".exe" ;; esac
cargo build --release --locked -p jafari-terminal-cli
mkdir -p apps/desktop/src-tauri/binaries
cp "target/release/jafari$EXT" "apps/desktop/src-tauri/binaries/jafari-$TRIPLE$EXT"
ARGS=(--config src-tauri/tauri.release.conf.json)
if [ -n "${1:-}" ]; then ARGS+=(--bundles "$1"); else
  case "$TRIPLE" in
    *linux*) ARGS+=(--bundles deb,rpm,appimage) ;;
    *windows*) ARGS+=(--bundles nsis,msi) ;;
    *apple*) ARGS+=(--bundles app,dmg) ;;
  esac
fi
pnpm --filter @jafari-terminal/desktop tauri build "${ARGS[@]}"
echo "Installers:"; find target/release/bundle -maxdepth 2 -type f \( -name '*.deb' -o -name '*.rpm' -o -name '*.AppImage' -o -name '*.exe' -o -name '*.msi' -o -name '*.dmg' \) -print
