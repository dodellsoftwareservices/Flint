#!/bin/sh
# Build "dist/Flint Chat-darwin-<arch>/Flint Chat.app" — a double-clickable app.
# The bundle remembers where this Flint checkout is so Swarm Mode and the
# .env key lookup keep working after the app is moved to /Applications.
set -eu
cd "$(dirname "$0")/.."
FLINT_ROOT_DIR="$(cd .. && pwd)"
[ -f build/icon.icns ] || sh scripts/make-icon.sh
printf '%s\n' "$FLINT_ROOT_DIR" > electron/flint-root.txt
trap 'rm -f electron/flint-root.txt' EXIT
env -u ELECTRON_RUN_AS_NODE npx --yes @electron/packager@20 . "Flint Chat" \
  --platform=darwin --arch="$(uname -m | sed 's/x86_64/x64/')" \
  --out=dist --overwrite --prune=true \
  --icon=build/icon.icns --app-bundle-id=com.dodellsoftware.flintchat \
  --app-category-type=public.app-category.developer-tools \
  --usage-description='{"Microphone":"Flint Chat uses the microphone only when you press the mic button to dictate a message."}' \
  --ignore='^/build($|/)' --ignore='^/specs($|/)' --ignore='^/README\.md$' \
  --ignore='^/test($|/)' --ignore='^/dist($|/)' --ignore='^/\.sessions($|/)' \
  --ignore='^/agent\.config\.json$' --ignore='^/SPEC\.md$' --ignore='^/scripts($|/)'
echo "Built: $(pwd)/dist/Flint Chat-darwin-$(uname -m | sed 's/x86_64/x64/')/Flint Chat.app"
