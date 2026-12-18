#!/bin/sh
# Builds, signs, notarizes and staples the fork's universal Mac app into
# dist/fork/ (docs/fork-signed-build.md). Reads no secret: the notarization
# credential is the keychain profile stored in the fork keychain.
set -eu
: "${INFINITARY_FORK_SOURCE_SHA:?pin the exact source commit}"
if [ "$(git rev-parse HEAD)" != "$INFINITARY_FORK_SOURCE_SHA" ] ||
   [ -n "$(git status --porcelain)" ]; then
  printf >&2 '%s\n' 'The fork build needs a clean checkout at the pinned source commit.'
  exit 1
fi
: "${INFINITARY_FORK_VERSION:?set the fork build version}"
# A stable X.Y.Z, or X.Y.Z-alpha.N when the fork is rebased on an upstream alpha.
# grep reads line by line, so a value holding a newline is refused first.
NUMBER='(0|[1-9][0-9]*)'
case "$INFINITARY_FORK_VERSION" in
  *"
"*) VERSION_OK=no ;;
  *) printf '%s\n' "$INFINITARY_FORK_VERSION" |
       grep -Eq "^$NUMBER\.$NUMBER\.$NUMBER(-alpha\.$NUMBER)?\$" && VERSION_OK=yes || VERSION_OK=no ;;
esac
if [ "$VERSION_OK" != yes ]; then
  printf >&2 '%s\n' 'The fork build version must be X.Y.Z, or X.Y.Z-alpha.N for an upstream alpha.'
  exit 1
fi
export INFINITARY_RELEASE_VERSION="$INFINITARY_FORK_VERSION"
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
node_modules/.bin/electron-builder --mac dir --universal --config electron-builder.fork.yml \
  "-c.extraMetadata.version=$INFINITARY_FORK_VERSION"
restore
trap - EXIT

APP="dist/mac-universal/Infinitary Fork.app"
# One architecture per call: the lipo in macOS 27 reads a second architecture
# after -verify_arch as another input file and refuses every app, whichever
# side of the input path the architectures sit.
for ARCH in x86_64 arm64; do
  /usr/bin/lipo "$APP/Contents/MacOS/Infinitary Fork" -verify_arch "$ARCH"
done
OUT="dist/fork"
mkdir -p "$OUT"
ditto -c -k --keepParent "$APP" "$OUT/notarize-upload.zip"
xcrun notarytool submit "$OUT/notarize-upload.zip" --keychain-profile "$PROFILE" --keychain "$KEYCHAIN" --wait
xcrun stapler staple "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
spctl --assess --type execute --verbose=4 "$APP"
rm -f "$OUT/notarize-upload.zip"
ditto -c -k --keepParent "$APP" "$OUT/Infinitary-Fork-universal.zip"
