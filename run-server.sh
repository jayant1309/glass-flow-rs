#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN="$DIR/target/release/glass-server"

if [ -x "$BIN" ]; then
  exec "$BIN"
else
  CARGO_BIN="$(command -v cargo || echo /opt/homebrew/bin/cargo)"
  [ -x "$CARGO_BIN" ] || CARGO_BIN="$HOME/.cargo/bin/cargo"
  exec "$CARGO_BIN" run --release --manifest-path "$DIR/Cargo.toml" -p glass-server
fi
