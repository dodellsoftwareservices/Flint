#!/bin/sh
# Builds build/icon.icns from scripts/icon/icon.html (macOS only: uses sips + iconutil).
set -eu
cd "$(dirname "$0")/.."
mkdir -p build/icon.iconset
env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/icon/render.js "$(pwd)/build/icon-1024.png"
for s in 16 32 128 256 512; do
  sips -z $s $s build/icon-1024.png --out build/icon.iconset/icon_${s}x${s}.png >/dev/null
  d=$((s*2)); sips -z $d $d build/icon-1024.png --out build/icon.iconset/icon_${s}x${s}@2x.png >/dev/null
done
iconutil -c icns build/icon.iconset -o build/icon.icns
rm -rf build/icon.iconset
echo "Wrote build/icon.icns"
