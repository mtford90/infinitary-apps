import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * The fork's packaging script (docs/fork-signed-build.md) must refuse an app
 * whose executable lacks either Mac slice before it makes the upload archive or
 * contacts Apple, and must carry a two-slice app on to the upload. The build,
 * keychain and Apple tools are stand-ins that log their calls; lipo is the
 * Mac's own, reading koffi's two real single-arch addons.
 */
// Intel Mac, ten runs: the two-slice case at its fastest 3.2 s, slowest 4.7 s.
vi.setConfig({ testTimeout: 15_000 });

const root = join(__dirname, "..");
const packageScript = join(root, "scripts", "package-fork-mac.sh");
const koffi = createRequire(createRequire(import.meta.url).resolve("koffi"));
const addon = (arch: "arm64" | "x64") =>
  join(
    dirname(koffi.resolve(`@koromix/koffi-darwin-${arch}/package.json`)),
    `darwin_${arch}`,
    "koffi.node",
  );

function standIn(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/** Runs the real script in a clean scratch checkout whose build yields `executable`. */
function packageWith(executable: string, version = "0.8.19") {
  const dir = scratchDir("infinitary-fork-package-");
  const checkout = join(dir, "checkout");
  const bin = join(dir, "bin");
  const log = join(dir, "calls.log");
  const logCall = (name: string) => `echo "${name} $*" >> "${log}"`;
  // Every tool the script runs by name, so no real keychain, build or Apple call happens.
  standIn(join(bin, "node"), "exit 0");
  standIn(
    join(bin, "security"),
    `${logCall("security")}\n[ "$1 $2 $3 $#" = "list-keychains -d user 3" ] && echo '    "${dir}/login.keychain-db"'\nexit 0`,
  );
  for (const tool of ["ditto", "xcrun", "codesign", "spctl"]) {
    standIn(join(bin, tool), `${logCall(tool)}\nexit 0`);
  }
  standIn(join(checkout, "node_modules", ".bin", "electron-vite"), "exit 0");
  const macOS = join(checkout, "dist", "mac-universal", "Infinitary Fork.app", "Contents", "MacOS");
  standIn(
    join(checkout, "node_modules", ".bin", "electron-builder"),
    `${logCall("electron-builder")}\nmkdir -p "${macOS}" && cp "${executable}" "${macOS}/Infinitary Fork"`,
  );
  writeFileSync(join(checkout, ".gitignore"), "dist/\n");
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fork package test", "-c", "user.email=fork@example.invalid", ...args],
      { cwd: checkout, env: gitEnv, encoding: "utf8" },
    ).trim();
  git("init", "--quiet");
  git("add", "--all");
  git("commit", "--quiet", "--message", "fixture");
  const result = spawnSync("/bin/sh", [packageScript], {
    cwd: checkout,
    encoding: "utf8",
    env: {
      ...gitEnv,
      HOME: dir,
      PATH: `${bin}:${process.env.PATH}`,
      INFINITARY_FORK_SOURCE_SHA: git("rev-parse", "HEAD"),
      INFINITARY_FORK_VERSION: version,
      INFINITARY_FORK_IDENTITY: "0000000000000000000000000000000000000000",
      INFINITARY_FORK_SIGNING_DIR: join(dir, "signing"),
    },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8") : "";
  return { result, calls, uploadZip: join(checkout, "dist", "fork", "notarize-upload.zip") };
}

// Intent: the fork rebased on an upstream alpha is built and signed at that
// alpha's version, so the script takes X.Y.Z-alpha.N beside a stable X.Y.Z and
// refuses any other shape before it touches a keychain or starts a build.
describe("the fork build's version", () => {
  it("packages an upstream alpha's version into the app", () => {
    const { calls } = packageWith(addon("arm64"), "0.8.20-alpha.218");
    expect(calls).toMatch(/^electron-builder .* -c\.extraMetadata\.version=0\.8\.20-alpha\.218$/m);
  });

  for (const version of ["v0.8.20-alpha.218", "0.8.20-beta.1", "0.8.20-alpha.01", "0.8"]) {
    it(`refuses ${version} before any keychain or build call`, () => {
      const { result, calls } = packageWith(addon("arm64"), version);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("The fork build version must be X.Y.Z");
      expect(calls).toBe("");
    });
  }
});

describe.skipIf(process.platform !== "darwin")("the fork's slice check before upload", () => {
  it("carries an executable with both Mac slices on to the Apple upload", () => {
    const universal = join(scratchDir("infinitary-fork-slices-"), "universal");
    execFileSync("/usr/bin/lipo", ["-create", addon("arm64"), addon("x64"), "-output", universal]);
    const { result, calls } = packageWith(universal);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(calls).toMatch(/^ditto -c -k --keepParent .*notarize-upload\.zip$/m);
    expect(calls).toMatch(/^xcrun notarytool submit .*notarize-upload\.zip /m);
  });

  for (const [present, missing] of [
    ["x64", "arm64"],
    ["arm64", "x86_64"],
  ] as const) {
    it(`refuses an executable without its ${missing} slice before any upload archive or Apple call`, () => {
      const thin = join(scratchDir("infinitary-fork-slices-"), `only-${present}`);
      copyFileSync(addon(present), thin);
      const { result, calls, uploadZip } = packageWith(thin);
      expect(result.status).not.toBe(0);
      // A usage error would refuse every executable, the two-slice one included.
      expect(result.stderr).not.toContain("usage:");
      expect(calls).not.toMatch(/^(ditto|xcrun) /m);
      expect(existsSync(uploadZip)).toBe(false);
    });
  }
});
