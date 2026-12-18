import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { publishForkUpdate } from "../scripts/forkUpdatePublisher";
import { hostEnv } from "../src/core/hostEnv";
import { DATABASE_VERSION } from "../src/core/storage/db";
import { MIGRATIONS } from "../src/core/storage/migrations";
import { PERSISTED_FORMAT_REVISION } from "../src/core/storage/savedDataCompatibility";
import { createForkUpdateChecker } from "../src/core/update/forkUpdates";
import { createUpdateSaving } from "../src/core/update/updateWork";
import { installedForkUpdateDriver } from "../src/main/host/forkStaging";
import { packagedForkPublisher } from "../src/main/userDataDir";
import { DEV_USER_DATA_FOLDER } from "../src/shared/userDataFolders";
import { git, commit as record } from "./helpers/forkStableSync";
import { loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

// Only the two trust decisions are stand-ins. Neither command may reach the Mac's keychains.
const checks = vi.hoisted(() => ({ signature: vi.fn(), beforeReceipt: vi.fn() }));
vi.mock("node:child_process", async (original) => {
  const child = await original<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const run = promisify(child.execFile);
  return {
    ...child,
    execFile: Object.assign(vi.fn(), {
      [promisify.custom]: async (file: string, args: string[], options: object) => {
        if (file === "/usr/bin/codesign") {
          checks.signature(args);
          return { stdout: "", stderr: "" };
        }
        if (file === "/usr/sbin/spctl")
          return { stdout: "", stderr: "source=Notarized Developer ID\n" };
        if (file !== "/usr/bin/ditto" && file !== "/usr/libexec/PlistBuddy") throw new Error(file);
        return run(file, args, options);
      },
    }),
  };
});
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync(from: string, to: string) {
      if (to.endsWith("/offer.json")) checks.beforeReceipt();
      fs.renameSync(from, to);
    },
  };
});
afterEach(() => vi.resetAllMocks());

const current = "0.8.20-alpha.218";
const publisher = packagedForkPublisher(() =>
  JSON.stringify(loadYamlFile("electron-builder.fork.yml").extraMetadata),
);
if (!publisher) throw new Error("Missing fork publisher");

function home() {
  const dir = realpathSync.native(scratchDir("fork-publish-"));
  const mirror = join(dir, "mirror");
  mkdirSync(mirror);
  git(mirror, "init", "--quiet");
  const storage = "src/core/storage";
  mkdirSync(join(mirror, storage), { recursive: true });
  for (const file of ["db.ts", "migrations.ts", "savedDataCompatibility.ts"]) {
    copyFileSync(join(storage, file), join(mirror, storage, file));
  }
  git(mirror, "add", storage);
  const receiver = record(
    mirror,
    "Receiving build",
    "package.json",
    JSON.stringify({ version: current }),
  );
  const commit = record(
    mirror,
    "Candidate source",
    "package.json",
    readFileSync("package.json", "utf8"),
  );
  const dataDir = join(dir, DEV_USER_DATA_FOLDER);
  mkdirSync(dataDir, { mode: 0o700 });
  const inbox = join(dataDir, "fork-update", "inbox");
  const offer = join(inbox, "offer.json");
  function build(version: string) {
    const bundle = join(dir, "Infinitary Fork.app");
    const contents = join(bundle, "Contents");
    const resources = join(contents, "Resources");
    mkdirSync(join(resources, "self-source"), { recursive: true });
    const map = JSON.stringify({ version, commit, modules: { "src/main/app.ts": "desktop" } });
    writeFileSync(join(resources, "self-map.json"), map);
    writeFileSync(join(resources, "self-source/self-map.json"), map);
    mkdirSync(join(contents, "MacOS"), { recursive: true });
    copyFileSync("/usr/bin/true", join(contents, "MacOS/Infinitary Fork"));
    writeFileSync(
      join(contents, "Info.plist"),
      `<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Infinitary Fork</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`,
    );
    const archive = join(dir, `${version}.zip`);
    execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", bundle, archive], {
      env: hostEnv(),
    });
    chmodSync(archive, 0o600);
    const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
    const pins = { version, commit, sha256 };
    const destination = join(inbox, `${sha256}.zip`);
    const publish = (
      overrides: Partial<
        typeof pins & { archive: string; current: string; receiver: string; host: string }
      > = {},
    ) => {
      const p = { ...pins, archive, current, receiver, host: hostname(), ...overrides };
      return publishForkUpdate([
        p.host,
        dataDir,
        p.current,
        p.receiver,
        mirror,
        p.archive,
        p.version,
        p.commit,
        p.sha256,
      ]);
    };
    return { archive, destination, pins, publish };
  }
  return { dir, dataDir, inbox, offer, build, mirror, receiver };
}

// INFI-237: publishing alone must give the installed fork an exact, private Restart offer.
describe.skipIf(process.platform !== "darwin")("private fork publication", () => {
  it("leaves a digest-pinned offer the packaged checker prepares for Restart", async () => {
    const { dataDir, inbox, offer, build } = home();
    const update = build("0.8.20");
    await update.publish();
    expect(checks.signature).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.stringContaining(`identifier "${publisher.bundleId}"`),
        expect.stringContaining(`certificate leaf[subject.OU] = "${publisher.teamId}"`),
      ]),
    );
    expect(JSON.parse(readFileSync(offer, "utf8"))).toEqual(update.pins);
    for (const path of [inbox, offer, update.destination]) {
      const stat = lstatSync(path);
      expect(stat.uid).toBe(process.getuid?.());
      expect(stat.mode & 0o777).toBe(path === inbox ? 0o700 : 0o600);
      expect(stat.isSymbolicLink()).toBe(false);
    }
    const reader = installedForkUpdateDriver({
      dataDir,
      executable: process.execPath,
      switchProfile: false,
      currentVersion: current,
      publisher,
      signal: new AbortController().signal,
    });
    const checker = createForkUpdateChecker(current, reader, createUpdateSaving(undefined), {
      intervalMs: 0,
    });
    expect(await checker.checkNow()).toMatchObject({
      phase: "ready",
      latestVersion: update.pins.version,
      prepared: update.pins.sha256,
      install: { restarts: true },
    });
  });

  it("refuses the wrong Mac, stale version, mismatched pins and failed signature without publishing", async () => {
    const { inbox, build, receiver } = home();
    const { publish } = build("0.8.20");
    await expect(publish({ host: `other-${hostname()}` })).rejects.toThrow("fork-wrong-home");
    await expect(publish({ current: "0.8.20+local" })).rejects.toThrow("fork-candidate-not-newer");
    await expect(publish({ version: "0.8.21" })).rejects.toThrow("fork-bundle-commit-mismatch");
    await expect(publish({ commit: receiver })).rejects.toThrow("fork-bundle-commit-mismatch");
    const other = build("0.8.21");
    await expect(publish({ sha256: other.pins.sha256 })).rejects.toThrow(
      "fork-archive-digest-mismatch",
    );
    checks.signature.mockImplementationOnce(() => {
      throw new Error("signature rejected");
    });
    await expect(publish()).rejects.toThrow("signature rejected");
    expect(readdirSync(inbox)).toEqual([]);
  });

  // INFI-20: an offer that would fail the launcher's exact format check must never reach staging.
  it("checks both pinned formats before preparing anything, even when the mirror tip moves", async () => {
    const { build, mirror, dataDir } = home();
    const { publish } = build("0.8.20");
    const revision = record(
      mirror,
      "Earlier persisted format",
      "src/core/storage/savedDataCompatibility.ts",
      "export const PERSISTED_FORMAT_REVISION = 1;\n",
    );
    await expect(publish({ receiver: revision })).rejects.toThrow(
      `receiving DATABASE_VERSION=${DATABASE_VERSION}, PERSISTED_FORMAT_REVISION=1; candidate DATABASE_VERSION=${DATABASE_VERSION}, PERSISTED_FORMAT_REVISION=${PERSISTED_FORMAT_REVISION}`,
    );
    git(
      mirror,
      "restore",
      "--source=HEAD^",
      "--staged",
      "--worktree",
      "src/core/storage/savedDataCompatibility.ts",
    );
    const database = record(
      mirror,
      "First database migration",
      "src/core/storage/migrations.ts",
      `export const MIGRATIONS = ${JSON.stringify(MIGRATIONS.slice(0, 1))};\n`,
    );
    await expect(publish({ commit: database })).rejects.toThrow(
      `candidate DATABASE_VERSION=1, PERSISTED_FORMAT_REVISION=${PERSISTED_FORMAT_REVISION}`,
    );
    await expect(publish({ commit: "6336265ede787a4c82301899f431a44621bc48bb" })).rejects.toThrow(
      "Cannot verify DATABASE_VERSION",
    );
    expect(checks.signature).not.toHaveBeenCalled();
    expect(readdirSync(dataDir)).toEqual([]);
    await expect(publish()).resolves.toMatchObject({ version: "0.8.20" });
  });

  it("keeps the previous receipt until the archive is complete and reuses an interrupted delivery without losing worker bytes", async () => {
    const { offer, build } = home();
    const first = build("0.8.20");
    const next = build("0.8.21");
    await first.publish();
    const previous = lstatSync(offer).ino;
    checks.beforeReceipt.mockImplementationOnce(() => {
      expect(lstatSync(offer).ino).toBe(previous);
      expect(readFileSync(next.destination)).toEqual(readFileSync(next.archive));
      throw new Error("interrupted before receipt");
    });
    await expect(next.publish()).rejects.toThrow("interrupted before receipt");
    expect(JSON.parse(readFileSync(offer, "utf8"))).toEqual(first.pins);
    const retained = lstatSync(next.destination).ino;
    await next.publish();
    expect(lstatSync(next.destination).ino).toBe(retained);
    expect(readFileSync(first.destination)).toEqual(readFileSync(first.archive));
    const published = lstatSync(offer).ino;
    await expect(first.publish()).rejects.toThrow("fork-offer-not-newer");
    await expect(next.publish()).rejects.toThrow("fork-offer-not-newer");
    expect(lstatSync(offer).ino).toBe(published);
    expect(JSON.parse(readFileSync(offer, "utf8"))).toEqual(next.pins);
  });

  it("serializes competing publishers before comparing the current receipt", async () => {
    const { build, offer } = home();
    const next = build("0.8.21");
    const older = build("0.8.20");
    const active = next.publish();
    await expect(older.publish()).rejects.toMatchObject({ code: "EAGAIN" });
    await active;
    expect(JSON.parse(readFileSync(offer, "utf8"))).toEqual(next.pins);
  });

  it("rejects links, public files and damaged orphan archives rather than following or overwriting them", async () => {
    const { dataDir, dir, build, inbox, offer } = home();
    const { publish, archive, destination } = build("0.8.20");
    const alias = join(dir, "alias.zip");
    symlinkSync(archive, alias);
    await expect(publish({ archive: alias })).rejects.toThrow("fork-unsafe-publish-path");
    const root = join(dataDir, "fork-update");
    symlinkSync(dir, root);
    await expect(publish()).rejects.toThrow("fork-inbox-directory-not-private");
    rmSync(root);
    chmodSync(archive, 0o644);
    await expect(publish()).rejects.toThrow("fork-inbox-file-not-private");
    chmodSync(archive, 0o600);
    chmodSync(inbox, 0o755);
    await expect(publish()).rejects.toThrow("fork-inbox-directory-not-private");
    chmodSync(inbox, 0o700);
    for (const path of [offer, destination]) {
      writeFileSync(path, "", { mode: 0o600 });
      chmodSync(path, 0o644);
      await expect(publish()).rejects.toThrow("fork-inbox-file-not-private");
      rmSync(path);
      symlinkSync(archive, path);
      await expect(publish()).rejects.toMatchObject({ code: "ELOOP" });
      expect(lstatSync(path).isSymbolicLink()).toBe(true);
      rmSync(path);
    }
    const partial = readFileSync(archive).subarray(0, 100);
    writeFileSync(destination, partial, { mode: 0o600 });
    await expect(publish()).rejects.toThrow("fork-existing-archive-mismatch");
    expect(readFileSync(destination)).toEqual(partial);
    expect(readdirSync(inbox)).toHaveLength(1);
  });
});
