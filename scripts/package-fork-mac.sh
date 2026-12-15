#!/bin/sh
# Builds, signs, notarizes and staples the fork's Apple silicon app into
# dist/fork/ (docs/fork-signed-build.md). Reads no secret: the notarization
# credential is the keychain profile stored in the fork keychain.
set -eu
DIR="${INFINITARY_FORK_SIGNING_DIR:-$HOME/.infinitary/fork-signing}"
KEYCHAIN="$DIR/fork-dev-id.keychain-db"
PROFILE="${INFINITARY_FORK_NOTARY_PROFILE:-infinitary-fork-notary}"
export INFINITARY_FORK_KEYCHAIN="$KEYCHAIN"
export INFINITARY_FORK_IDENTITY="${INFINITARY_FORK_IDENTITY:?set the certificate SHA-1}"

node scripts/generate-messages.ts --compiled
node scripts/build-tailscale.ts
node_modules/.bin/electron-vite build
node scripts/generate-self-source.mjs
node scripts/release-notes.ts generate --dev --out packaging/generated/release-notes.json

# codesign resolves the identity through the user search list, so the fork
# keychain joins it for the signing step only and the saved list returns after.
ORIGINAL_LIST=$(security list-keychains -d user | tr -d '"' | sed 's/^ *//')
restore() { # shellcheck disable=SC2086
  echo "$ORIGINAL_LIST" | xargs security list-keychains -d user -s; }
trap restore EXIT
security unlock-keychain -p "" "$KEYCHAIN"
# shellcheck disable=SC2086
echo "$ORIGINAL_LIST" | xargs security list-keychains -d user -s "$KEYCHAIN"
node_modules/.bin/electron-builder --mac dir --arm64 --config electron-builder.fork.yml
restore
trap - EXIT

APP="dist/mac-arm64/Infinitary Fork.app"
OUT="dist/fork"
mkdir -p "$OUT"
ditto -c -k --keepParent "$APP" "$OUT/notarize-upload.zip"
xcrun notarytool submit "$OUT/notarize-upload.zip" --keychain-profile "$PROFILE" --keychain "$KEYCHAIN" --wait
xcrun stapler staple "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
spctl --assess --type execute --verbose=4 "$APP"
rm -f "$OUT/notarize-upload.zip"
ditto -c -k --keepParent "$APP" "$OUT/Infinitary-Fork-arm64.zip"
