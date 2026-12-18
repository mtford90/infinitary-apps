# The fork's signed build

Repo rule: this page describes how to build the signed fork for a hand install or a private update offer.
It does not change how stock builds are packaged.

`scripts/package-fork-mac.sh` builds a universal app named Infinitary Fork, signs it with the fork team's Developer ID Application certificate, notarizes it, staples the ticket and writes `dist/fork/Infinitary-Fork-universal.zip`.
The build is never published to the public release feed; the zip is handed off privately.

## What the build is

- It extends `electron-builder.dev.yml`, so it keeps the dev flavor's app id and its own profile folder (`docs/local-code-signing.md`).
  It opens beside the installed release without touching that app's data.
- `electron-builder.fork.yml` turns the hardened runtime on and routes signing through `scripts/sign-fork-mac.mjs`.
  The release hook's designated requirement names the release teams, which this team's certificate does not satisfy, so the fork hook keeps the certificate's default requirement.
- The universal app runs on both Apple silicon and Intel Macs.
  The fork overlay stamps its publisher while keeping the separate development profile.
- The initial updater-enabled copy is installed by hand.
  It looks for verified private offers after that (`docs/fork-stable-sync.md`).

## What it needs

- The exact approved source SHA in `INFINITARY_FORK_SOURCE_SHA` and a clean checkout at that commit.
  For an update artifact, use the checkout and SHA returned by `scripts/prepare-fork-update.ts` from the eligible producer handoff, not a branch tip.
- The build version in `INFINITARY_FORK_VERSION`, as a bare `X.Y.Z`.
  For an update artifact, use the version of the verified upstream tag, without its `v` prefix.
  This version goes in both packaged app metadata and embedded source metadata; the checked-in development version does not advance with upstream tags.
- The certificate and its key in a dedicated keychain file, `~/.infinitary/fork-signing/fork-dev-id.keychain-db`, with the certificate's SHA-1 in `INFINITARY_FORK_IDENTITY`.
  Never use the login keychain or another project's signing material.
- A notarization credential kept in that keychain as the `notarytool` profile `infinitary-fork-notary` (override with `INFINITARY_FORK_NOTARY_PROFILE`).
  Store it through Secrets and a pseudo-terminal so the password never reaches a command line.
- Node 24 and the pnpm version from `package.json` on `PATH`.
  With mise, run `mise install` in the checkout and use an activated shell or `mise exec -- pnpm check:changed`.
  The fork's `.tool-versions` selects the npm package because mise's default pnpm backend lacks an Intel Mac build for this version.
  Without mise, a Corepack shim first on `PATH` also selects the pinned version for nested commands.

The script puts the fork keychain on the user's keychain search list for the packaging step only and restores the saved list afterwards.

## Checking a build

`codesign --verify --deep --strict`, `spctl --assess --type execute` (source: Notarized Developer ID) and `xcrun stapler validate` on the unzipped app all pass.
The script runs the first two.
Before it makes the upload archive, it checks that the app's executable carries both the `arm64` and `x86_64` slices, and stops without contacting Apple if either is missing.

## Publishing a private offer

Run `mise exec -- pnpm exec node scripts/publish-fork-update.ts HOSTNAME FORK_DATA_DIR CURRENT_VERSION CURRENT_COMMIT LOCAL_MIRROR ARCHIVE VERSION COMMIT SHA256` on the selected home Mac from a trusted checkout.
Use its exact hostname, the running fork's version and full embedded commit, and the canonical absolute path of its existing `infinitary-dev` directory, not the stock profile or the inbox itself.
Give the canonical absolute path of a trusted local Git mirror containing both build commits, not just their upstream tags.
Supply the canonical absolute path of a private, single-link archive and the independently trusted build version, full source commit and SHA-256 from the signed build handoff, not values inferred from the received zip or a later branch tip.
The command refuses another computer, linked paths and unsafe permissions rather than changing them.

Before preparing an offer, the command reads `DATABASE_VERSION` (the migration count) and `PERSISTED_FORMAT_REVISION` from the two exact Git commits without running their code.
It refuses unreadable formats or a difference in either number, because the launcher's independent check requires equality even for a newer build.
The command locks `fork-update/inbox` for one publisher, requires a version strictly above both the running version and any previous offer, and checks a private copy through the packaged verifier with the fork overlay's publisher.
It syncs the complete digest-named archive before atomically replacing `offer.json` and prints the published pins as JSON.
A competing writer fails while the lock is held; the kernel releases the lock on exit.
After interruption, an unchanged receipt leaves the old offer in force; rerunning verifies any already placed archive before reusing it and refuses a replay if the receipt advanced.
Older archives stay available to paired workers.
The [installed reader](fork-stable-sync.md) verifies the offer again on its next check before offering Restart; publishing never activates an update.
