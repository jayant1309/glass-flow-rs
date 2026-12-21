#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_BUNDLE="$DIR/target/release/bundle/macos/Glass Flow.app"
ALT_BUNDLE="$DIR/src-tauri/target/release/bundle/macos/Glass Flow.app"

if [ -d "$APP_BUNDLE" ]; then
  echo "Opening Glass Flow.app..."
  open "$APP_BUNDLE"
elif [ -d "$ALT_BUNDLE" ]; then
  echo "Opening Glass Flow.app..."
  open "$ALT_BUNDLE"
else
  CARGO_BIN="$(command -v cargo || echo /opt/homebrew/bin/cargo)"
  [ -x "$CARGO_BIN" ] || CARGO_BIN="$HOME/.cargo/bin/cargo"
  echo "Running Glass Flow desktop binary..."
  exec "$CARGO_BIN" run --release --manifest-path "$DIR/Cargo.toml" -p glass-desktop
fi
