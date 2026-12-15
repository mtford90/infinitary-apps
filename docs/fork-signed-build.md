# The fork's signed build

Repo rule: this page describes how the fork builds a signed app for hand installation; it changes no Infinitary app behavior.

`scripts/package-fork-mac.sh` builds an Apple silicon app named Infinitary Fork, signs it with the fork team's Developer ID Application certificate, notarizes it, staples the ticket and writes `dist/fork/Infinitary-Fork-arm64.zip`.
The build is never published; the person copies the zip to the Mac that installs it.

## What the build is

- It extends `electron-builder.dev.yml`, so it keeps the dev flavor's app id and its own profile folder (`docs/local-code-signing.md`).
  It opens beside the installed release without touching that app's data.
- `electron-builder.fork.yml` turns the hardened runtime on and routes signing through `scripts/sign-fork-mac.mjs`.
  The release hook's designated requirement names the release teams, which this team's certificate does not satisfy, so the fork hook keeps the certificate's default requirement.
- It targets arm64 only.
  A universal merge is not needed for a hand-installed copy.
- Updates are manual: install the next zip over the old app.

## What it needs

- The certificate and its key in a dedicated keychain file, `~/.infinitary/fork-signing/fork-dev-id.keychain-db`, with the certificate's SHA-1 in `INFINITARY_FORK_IDENTITY`.
  Never use the login keychain or another project's signing material.
- A notarization credential kept in that keychain as the `notarytool` profile `infinitary-fork-notary` (override with `INFINITARY_FORK_NOTARY_PROFILE`).
  Store it through Secrets and a pseudo-terminal so the password never reaches a command line.
- The pinned pnpm on `PATH`.
  On an Intel Mac whose ambient pnpm fails its identity check, put a `pnpm` shim that runs `corepack pnpm` first.

The script puts the fork keychain on the user's keychain search list for the packaging step only and restores the saved list afterwards.

## Checking a build

`codesign --verify --deep --strict`, `spctl --assess --type execute` (source: Notarized Developer ID) and `xcrun stapler validate` on the unzipped app all pass.
The script runs the first two.
