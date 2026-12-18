#!/usr/bin/env node
// electron-builder's `mac.sign` hook for electron-builder.fork.yml: signs the
// whole bundle inside-out with the Developer ID Application certificate whose
// SHA-1 is in INFINITARY_FORK_IDENTITY, from the keychain file in
// INFINITARY_FORK_KEYCHAIN. It must be the hook: electron-builder flips the
// fuses immediately before signing, and Apple silicon kills a fuse-flipped
// binary that is not re-signed. The designated requirement stays the
// certificate's default, which the release hook's multi-team requirement would
// not satisfy for this team (scripts/sign-release-mac.mjs).

import { createRequire } from "node:module";

function resolveOsxSign() {
  const require = createRequire(import.meta.url);
  const electronBuilder = createRequire(require.resolve("electron-builder/package.json"));
  const appBuilderLib = createRequire(electronBuilder.resolve("app-builder-lib/package.json"));
  return appBuilderLib("@electron/osx-sign");
}

export async function sign(configuration) {
  const identity = process.env.INFINITARY_FORK_IDENTITY;
  const keychain = process.env.INFINITARY_FORK_KEYCHAIN;
  if (!identity || !keychain) {
    throw new Error("set INFINITARY_FORK_IDENTITY and INFINITARY_FORK_KEYCHAIN (docs/fork-signed-build.md)");
  }
  const { signAsync } = resolveOsxSign();
  await signAsync({ ...configuration, identity, keychain });
}

export default sign;
