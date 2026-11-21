#!/bin/sh
# Package Flint Chat, put it in /Applications and pin it to the Dock.
# Re-run after pulling changes: it replaces the installed copy and keeps your chats
# (they live in ~/Library/Application Support/FlintChat, not in the app).
set -eu
cd "$(dirname "$0")/.."
APP_NAME="Flint Chat.app"
DEST="/Applications/$APP_NAME"
sh scripts/package.sh
SRC="dist/Flint Chat-darwin-$(uname -m | sed 's/x86_64/x64/')/$APP_NAME"

# Quit a running copy so the bundle can be replaced.
osascript -e 'tell application id "com.dodellsoftware.flintchat" to quit' >/dev/null 2>&1 || true
sleep 1
rm -rf "$DEST"
ditto "$SRC" "$DEST"
echo "Installed: $DEST"

# Pin to the Dock once.
if ! defaults read com.apple.dock persistent-apps 2>/dev/null | grep -q "Flint%20Chat.app"; then
  defaults write com.apple.dock persistent-apps -array-add \
    "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>file://$(printf '%s' "$DEST" | sed 's/ /%20/g')/</string><key>_CFURLStringType</key><integer>15</integer></dict></dict></dict>"
  killall Dock
  echo "Added to the Dock."
else
  echo "Already in the Dock."
fi
