#!/bin/sh
set -eu

REPO="jayant1309/glass-flow-rs"
ASSET_NAME="Glass-Flow-macOS-arm64.zip"
APP_NAME="Glass Flow.app"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Glass Flow macOS installer only runs on macOS." >&2
  exit 1
fi

echo "Finding latest macOS release from ${REPO}..."
DOWNLOAD_URL=$(curl -fsSL -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/${REPO}/releases?per_page=15" | \
  python3 -c '
import json, sys
asset_name = sys.argv[1]
releases = json.load(sys.stdin)
for rel in releases:
    if rel.get("draft") or rel.get("prerelease"):
        continue
    for asset in rel.get("assets", []):
        if asset.get("name") == asset_name and asset.get("browser_download_url"):
            print(asset["browser_download_url"])
            sys.exit(0)
sys.exit(1)
' "$ASSET_NAME") || {
  echo "Could not find ${ASSET_NAME} in recent GitHub releases." >&2
  exit 1
}

TMP_DIR=$(mktemp -d)
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "Downloading ${ASSET_NAME}..."
curl -fL --progress-bar "$DOWNLOAD_URL" -o "$TMP_DIR/$ASSET_NAME"

echo "Extracting ${APP_NAME}..."
ditto -x -k "$TMP_DIR/$ASSET_NAME" "$TMP_DIR/out"

SRC_APP="$TMP_DIR/out/$APP_NAME"
if [ ! -d "$SRC_APP" ]; then
  SRC_APP=$(find "$TMP_DIR/out" -maxdepth 3 -name "*.app" -type d | head -n 1 || true)
fi
if [ -z "$SRC_APP" ] || [ ! -d "$SRC_APP" ]; then
  echo "Error: Could not locate ${APP_NAME} inside downloaded archive." >&2
  exit 1
fi

if [ -w "/Applications" ]; then
  DEST_DIR="/Applications"
else
  DEST_DIR="$HOME/Applications"
  mkdir -p "$DEST_DIR"
fi
DEST_APP="$DEST_DIR/$APP_NAME"

echo "Installing to ${DEST_APP}..."
if [ -d "$DEST_APP" ]; then
  rm -rf "$DEST_APP"
fi
ditto "$SRC_APP" "$DEST_APP"

if command -v xattr >/dev/null 2>&1; then
  xattr -dr com.apple.quarantine "$DEST_APP" 2>/dev/null || true
fi

if command -v codesign >/dev/null 2>&1; then
  codesign --verify --deep --strict "$DEST_APP" 2>/dev/null || true
fi

echo "Installed Glass Flow to ${DEST_APP}"
open "$DEST_APP"
