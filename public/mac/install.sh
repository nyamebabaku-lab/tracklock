#!/bin/bash
# TrackLock Pro for Mac: installer. Run the exact command from your TrackLock dashboard (Add a device → Mac):
#   curl -fsSL https://nyamebabaku-lab.github.io/tracklock/mac/install.sh | sudo bash -s -- <device key>
set -euo pipefail
KEY="${1:-}"
BASE="https://github.com/nyamebabaku-lab/tracklock/releases/download/mac"
fail() { echo "✗ $*" >&2; exit 1; }
[ "$(uname)" = "Darwin" ] || fail "This installer is for Mac."
[ "$(id -u)" = "0" ] || fail "Run it with sudo: copy the whole command from the dashboard."
[[ "$KEY" =~ ^[0-9a-f]{64}$ ]] || fail "The device key is missing. Copy the whole command from the dashboard (Add a device → Mac)."
major=$(sw_vers -productVersion | cut -d. -f1); [ "$major" -ge 11 ] || fail "TrackLock needs macOS 11 (Big Sur) or newer."

TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
echo "Downloading TrackLock Pro…"
curl -fsSL "$BASE/version.txt" -o "$TMP/version.txt" || fail "Download failed. Check the internet connection."
curl -fSL --progress-bar "$BASE/TrackLock-mac.zip" -o "$TMP/TrackLock-mac.zip" || fail "Download failed. Check the internet connection."
want=$(awk '{print $2}' "$TMP/version.txt"); got=$(shasum -a 256 "$TMP/TrackLock-mac.zip" | awk '{print $1}')
[ "$want" = "$got" ] || fail "The download was damaged (checksum mismatch). Try again."
ditto -x -k "$TMP/TrackLock-mac.zip" "$TMP/"
"$TMP/TrackLock.app/Contents/MacOS/TrackLock" --version >/dev/null || fail "This Mac can't run the downloaded app."

launchctl bootout system/app.tracklock.daemon 2>/dev/null || true
rm -rf /Applications/TrackLock.app
mv "$TMP/TrackLock.app" /Applications/TrackLock.app
chown -R root:wheel /Applications/TrackLock.app
chmod -R go-w /Applications/TrackLock.app
echo "Installed TrackLock Pro $(awk '{print $1}' "$TMP/version.txt")."
/Applications/TrackLock.app/Contents/MacOS/TrackLock --setup "$KEY" < /dev/tty
