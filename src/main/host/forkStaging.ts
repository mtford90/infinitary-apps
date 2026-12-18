import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, open, readdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { promisify } from "node:util";
import { hostEnv } from "@core/hostEnv";
import { readSelfSourceIdentity } from "@core/selfSource/resolve";
import type { ForkUpdateDriver, PreparedForkUpdate } from "@core/update/forkUpdates";
import { GIT_COMMIT, SHA256 } from "@core/update/updateChannels";
import { buildIdentitySchema } from "@shared/buildIdentity";
import { isNewerVersion } from "@shared/semver";
import type { ForkWorkerOffer, ForkWorkerTarget } from "@shared/workUpdate";
import { z } from "zod";
import { bundleOf } from "../runReopen";
import {
  armPackagedForkActivation,
  committedForkForWorkers,
  forkOwnerHandoff,
  forkReopenTarget,
  forkUpdateRoot,
  retainedForkStages,
} from "./forkActivation";

const exec = promisify(execFile);
const run = (file: string, args: string[], signal?: AbortSignal) =>
  exec(file, args, { env: { ...hostEnv(), LC_ALL: "C" }, signal });

type Publisher = NonNullable<import("@shared/buildIdentity").BuildIdentity["forkPublisher"]>;

async function verifyPublisher(bundle: string, publisher: Publisher, signal?: AbortSignal) {
  const { bundleId, teamId } = buildIdentitySchema.shape.forkPublisher.unwrap().parse(publisher);
  // i18n-exempt: Developer ID requirement syntax read by codesign, never displayed.
  const requirement = [
    "anchor apple generic",
    `identifier "${bundleId}"`,
    "certificate 1[field.1.2.840.113635.100.6.2.6] exists",
    "certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
    `certificate leaf[subject.OU] = "${teamId}"`,
  ].join(" and ");
  await run(
    "/usr/bin/codesign",
    ["--verify", "--all-architectures", "--deep", "--strict", `-R=${requirement}`, bundle],
    signal,
  );
}

async function verifyBuild(bundle: string, version: string, commit: string, signal?: AbortSignal) {
  const resourcesPath = join(bundle, "Contents/Resources");
  const build = readSelfSourceIdentity({
    isPackaged: true,
    resourcesPath,
    appPath: join(resourcesPath, "app.asar"),
    version,
    computer: "",
  });
  if (build.commit !== commit) throw new Error("fork-bundle-commit-mismatch");
  const plist = join(bundle, "Contents", "Info.plist");
  // i18n-exempt: command syntax read by PlistBuddy, never displayed.
  const plistField = async (field: "CFBundleShortVersionString" | "CFBundleExecutable") =>
    (await run("/usr/libexec/PlistBuddy", ["-c", `Print :${field}`, plist], signal)).stdout.trim();
  if ((await plistField("CFBundleShortVersionString")) !== version)
    throw new Error("fork-bundle-version-mismatch");
  const name = await plistField("CFBundleExecutable");
  if (!/^[A-Za-z0-9][A-Za-z0-9 .-]*$/.test(name)) throw new Error("fork-bundle-executable-invalid");
  return join(bundle, "Contents", "MacOS", name);
}

/** The hand-installed bundle redirects normal starts before either copy opens the profile. */
export async function followCommittedFork(options: {
  dataDir: string;
  runningBundle: string;
  publisher: Publisher;
  args: readonly string[];
  command: boolean;
}): Promise<"here" | "hold" | "redirected"> {
  const runningBundle = await realpath(options.runningBundle);
  const root = forkUpdateRoot(
    await realpath(options.dataDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return options.dataDir;
      throw error;
    }),
  );
  const stage = await realpath(join(root, "staged")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return join(root, "staged");
    throw error;
  });
  const inStage = (path: string) => {
    const fromStage = relative(stage, path);
    return (
      !isAbsolute(fromStage) &&
      !fromStage.startsWith(`..${sep}`) &&
      fromStage !== ".." &&
      fromStage !== ""
    );
  };
  const target = await forkReopenTarget(
    root,
    runningBundle,
    inStage(runningBundle) ? "" : runningBundle,
  );
  if (target.kind !== "committed") return target.kind;
  const bundle = await realpath(target.bundle);
  if (!inStage(bundle) || !bundle.endsWith(".app")) throw new Error("fork-reopen-outside-stage");
  if (bundle === runningBundle) return "here";
  await verifyPublisher(bundle, options.publisher);
  const executable = await verifyBuild(bundle, target.version, target.commit);
  if (options.command) {
    // Keep the terminal and service manager attached to the original process and its exit status.
    if (!process.execve) throw new Error("fork-command-exec-unavailable");
    return process.execve(executable, [executable, ...options.args], hostEnv());
  }
  const child = spawn(executable, options.args, {
    env: hostEnv(),
    detached: true,
    stdio: "ignore",
  });
  await once(child, "spawn");
  child.unref();
  return "redirected";
}

type ForkArtifact = Readonly<{ archive: string; sha256: string; version: string; commit: string }>;

const forkInboxReceipt = z.strictObject({
  sha256: z.string().regex(SHA256),
  version: z.string().min(1),
  commit: z.string().regex(GIT_COMMIT),
});

async function retireUnusedStages(root: string, installedExecutable: string): Promise<void> {
  const running = bundleOf(installedExecutable);
  if (!running) return;
  const kept = await retainedForkStages(root);
  if (!kept) return;
  const staging = join(root, "staged");
  const dir = await lstat(staging).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!dir?.isDirectory()) return;
  const protectedNames = new Set(
    [running, ...kept].map((bundle) => basename(dirname(dirname(bundle)))),
  );
  for (const entry of await readdir(staging, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^candidate-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    if (!protectedNames.has(entry.name)) await rm(join(staging, entry.name), { recursive: true });
  }
}

async function readPrivateForkArtifact(root: string): Promise<ForkArtifact | null> {
  const inbox = join(root, "inbox");
  const file = await open(
    join(inbox, "offer.json"),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!file) return null;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
      throw new Error("fork-inbox-receipt-not-private");
    const receipt = forkInboxReceipt.parse(JSON.parse(await file.readFile("utf8")));
    return { ...receipt, archive: join(inbox, `${receipt.sha256}.zip`) };
  } finally {
    await file.close();
  }
}

/** A worker verifies its private artifact afresh against its authenticated home's pinned offer. */
export async function stageForkWorkerArchive(
  dataDir: string,
  currentVersion: string,
  offer: ForkWorkerOffer,
  signal: AbortSignal,
  fetch: (into: Writable, signal: AbortSignal) => Promise<void>,
) {
  const { bundle, directory } = await stageForkBundle({
    archive: async (zip) => {
      const stop = new AbortController();
      const transfer = AbortSignal.any([signal, stop.signal]);
      const stream = createWriteStream(zip, { flags: "wx", mode: 0o600, signal: transfer });
      try {
        await Promise.all([finished(stream), fetch(stream, transfer)]);
      } finally {
        stop.abort();
      }
    },
    sha256: offer.digest,
    version: offer.version,
    commit: offer.commit,
    stagingRoot: join(forkUpdateRoot(dataDir), "staged"),
    publisher: offer.publisher,
    currentVersion,
    signal,
  });
  return { bundle, drop: () => rm(directory, { recursive: true, force: true }) };
}

type InstalledForkOptions = {
  dataDir: string;
  executable: string;
  switchProfile: boolean;
  currentVersion: string;
  publisher: { teamId: string; bundleId: string };
  signal: AbortSignal;
  restoreOwner?: () => void | Promise<void>;
};

type WorkerSource = () => (ForkWorkerTarget & { archive: string }) | null;

function committedWorkerSource(options: InstalledForkOptions): WorkerSource {
  const root = forkUpdateRoot(options.dataDir);
  const bundle = bundleOf(options.executable);
  return () => {
    const target = bundle && committedForkForWorkers(root, bundle);
    if (!target || target.version !== options.currentVersion) return null;
    return {
      ...target,
      publisher: options.publisher,
      archive: join(root, "inbox", `${target.digest}.zip`),
    };
  };
}

/** Only the window can stage and activate. The command keeps serving the last acknowledged build. */
export function installedForkHome(
  options: Omit<InstalledForkOptions, "publisher"> & {
    publisher: Publisher | undefined;
    windowless: boolean;
  },
): { driver?: ForkUpdateDriver; workerSource?: WorkerSource } {
  const { publisher, windowless, ...setup } = options;
  if (!publisher) return {};
  if (windowless) return { workerSource: committedWorkerSource({ ...setup, publisher }) };
  const driver = installedForkUpdateDriver({ ...setup, publisher });
  return { workerSource: driver.workerSource, driver };
}

/** The delivery side renames the receipt into place after the digest-named archive is complete. */
export function installedForkUpdateDriver(
  options: InstalledForkOptions,
): ForkUpdateDriver & { workerSource: WorkerSource } {
  const root = forkUpdateRoot(options.dataDir);
  let swept = false;
  const driver = forkUpdateDriver({
    ...options,
    stagingRoot: join(root, "staged"),
    readArtifact: async () => {
      if (!swept) {
        swept = true;
        await retireUnusedStages(root, options.executable).catch((error: unknown) => {
          console.warn("[fork-update] obsolete stage cleanup failed", error);
        });
      }
      const artifact = await readPrivateForkArtifact(root);
      // A receipt left in place after successful activation is not a new offer.
      return artifact && isNewerVersion(artifact.version, options.currentVersion) ? artifact : null;
    },
    armTrial: (candidate) => armPackagedForkActivation({ ...options, candidate }),
  });
  return { ...driver, workerSource: committedWorkerSource(options) };
}

/** The artifact reader belongs to the private delivery channel and never looks up a Git ref. */
export function forkUpdateDriver(options: {
  stagingRoot: string;
  currentVersion: string;
  publisher: { teamId: string; bundleId: string };
  signal: AbortSignal;
  readArtifact: () => Promise<ForkArtifact | null>;
  restoreOwner?: () => void | Promise<void>;
  armTrial: (candidate: PreparedForkUpdate) => Promise<{
    /** Disarm the exact ticket and leave or restore the prior owner before resolving. */
    cancelAndRestore: () => Promise<void>;
    release?: () => Promise<void>;
  }>;
}): ForkUpdateDriver {
  let staged: PreparedForkUpdate | undefined;
  let stagedDirectory: string | undefined;
  let pending: Promise<PreparedForkUpdate | null> | undefined;
  const handoff = forkOwnerHandoff(options.armTrial, options.restoreOwner);
  return {
    prepare: () => {
      if (handoff.claimed()) return Promise.resolve(null);
      pending ??= (async () => {
        const artifact = await options.readArtifact();
        if (!artifact) return staged ?? null;
        if (staged?.digest === artifact.sha256) {
          if (staged.version !== artifact.version || staged.commit !== artifact.commit)
            throw new Error("fork-artifact-metadata-mismatch");
          return staged;
        }
        const { bundle, directory } = await stageForkBundle({
          ...artifact,
          stagingRoot: options.stagingRoot,
          currentVersion: staged?.version ?? options.currentVersion,
          publisher: options.publisher,
          signal: options.signal,
        });
        staged = Object.freeze({
          version: artifact.version,
          commit: artifact.commit,
          digest: artifact.sha256,
          bundle,
        });
        const previous = stagedDirectory;
        stagedDirectory = directory;
        if (previous) {
          await rm(previous, { recursive: true, force: true }).catch((error: unknown) => {
            console.warn("[fork-update] retired stage cleanup failed", error);
          });
        }
        return staged;
      })().finally(() => {
        pending = undefined;
      });
      return pending;
    },
    activate: async (candidate, releaseOwner, workers) => {
      if (pending || handoff.claimed() || candidate !== staged)
        throw new Error("fork-stage-no-longer-ready");
      await handoff.transfer(workers?.length ? { ...candidate, workers } : candidate, releaseOwner);
    },
  };
}

async function isUniversalMacExecutable(path: string): Promise<boolean> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const scratch = Buffer.alloc(8);
    if ((await file.read(scratch, 0, 8, 0)).bytesRead !== 8) return false;
    const magic = scratch.readUInt32BE(0);
    // Apple writes fat headers in network order, with separate 32-bit and 64-bit layouts.
    if (magic !== 0xcafebabe && magic !== 0xcafebabf) return false;
    const archCount = scratch.readUInt32BE(4);
    const entrySize = magic === 0xcafebabe ? 20 : 32;
    const { size } = await file.stat();
    if (8 + archCount * entrySize > size) return false;
    let intel = false;
    let arm = false;
    for (let index = 0; index < archCount; index++) {
      if ((await file.read(scratch, 0, 4, 8 + index * entrySize)).bytesRead !== 4) return false;
      const cpu = scratch.readUInt32BE(0);
      intel ||= cpu === 0x01000007;
      arm ||= cpu === 0x0100000c;
      if (intel && arm) return true;
    }
    return false;
  } finally {
    await file.close();
  }
}

/**
 * Holds the archive whose digest came from the authenticated fork manifest.
 * The manifest cannot pick the publisher: it comes from the running fork.
 * Neither unpacking nor checking asks Squirrel, LaunchServices, or a running
 * process to install the bundle. The running app remains the fallback.
 */
async function stageForkBundle(options: {
  stagingRoot: string;
  archive: string | ((destination: string) => Promise<void>);
  sha256: string;
  version: string;
  commit: string;
  currentVersion: string;
  publisher: { teamId: string; bundleId: string };
  signal: AbortSignal;
}): Promise<{ directory: string; bundle: string }> {
  const { archive, sha256, version, commit, signal } = options;
  if (
    !SHA256.test(sha256) ||
    !GIT_COMMIT.test(commit) ||
    !isNewerVersion(version, options.currentVersion)
  )
    throw new Error("fork-candidate-not-newer");
  signal.throwIfAborted();
  await mkdir(options.stagingRoot, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(options.stagingRoot, "candidate-"));
  try {
    const zip = join(directory, "candidate.zip");
    if (typeof archive === "string") await copyFile(archive, zip, constants.COPYFILE_EXCL);
    else await archive(zip);
    const hash = createHash("sha256");
    for await (const part of createReadStream(zip, { signal })) hash.update(part);
    if (hash.digest("hex") !== sha256) throw new Error("fork-archive-digest-mismatch");

    const unpacked = join(directory, "unpacked");
    const command = (file: string, args: string[]) => run(file, args, signal);
    await command("/usr/bin/ditto", ["-x", "-k", zip, unpacked]);
    const bundles = (await readdir(unpacked, { withFileTypes: true })).filter((entry) =>
      entry.name.endsWith(".app"),
    );
    const entry = bundles[0];
    if (bundles.length !== 1 || !entry?.isDirectory()) throw new Error("fork-archive-bundle-count");
    const bundle = join(unpacked, entry.name);
    await verifyPublisher(bundle, options.publisher, signal);
    const assessed = await command("/usr/sbin/spctl", [
      "--assess",
      "--type",
      "execute",
      "--ignore-cache",
      "--no-cache",
      "--verbose=4",
      bundle,
    ]);
    if (!/^source=Notarized Developer ID\r?$/m.test(assessed.stderr))
      throw new Error("fork-notarization-not-recognized");

    const executable = await verifyBuild(bundle, version, commit, signal);
    if (!(await isUniversalMacExecutable(executable))) throw new Error("fork-bundle-not-universal");
    await rm(zip);
    signal.throwIfAborted();
    return { directory, bundle };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
