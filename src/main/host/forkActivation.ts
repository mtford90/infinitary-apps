import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { predatesBoot } from "@core/helper/lock";
import { hostEnv } from "@core/hostEnv";
import { DATABASE_VERSION } from "@core/storage/db";
import { PERSISTED_FORMAT_REVISION } from "@core/storage/savedDataCompatibility";
import type { PreparedForkUpdate } from "@core/update/forkUpdates";
import { UPDATE_RETURN_MS } from "@shared/workUpdate";
import { z } from "zod";

const ownerSchema = z.strictObject({
  pid: z.number().int().positive(),
  birth: z.string().regex(/^\d+:\d+$/),
});
type Owner = z.infer<typeof ownerSchema>;
type ReadBirth = (pid: number) => Promise<string | null>;

const exec = promisify(execFile);
async function readBirthOf(pid: number): Promise<string | null> {
  try {
    const { stdout } = await exec(process.execPath, ["fork-process-instance", String(pid)], {
      env: hostEnv(),
      timeout: 2000,
    });
    return ownerSchema.shape.birth.parse(stdout.trim());
  } catch (error) {
    if ((error as { code?: unknown }).code === 2) return null;
    throw error;
  }
}

async function readOwner(pid: number, readBirth: ReadBirth): Promise<Owner> {
  return ownerSchema.parse({ pid, birth: await readBirth(pid) });
}

const trialSchema = z.strictObject({
  id: z.uuid(),
  bundle: z.string().min(1),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  version: z.string().min(1),
  database: z.number().int().positive(),
  persisted: z.number().int().positive(),
  fallbackBundle: z.string().min(1).optional(),
  workers: z.array(z.string().min(1)).optional(),
  owners: z
    .strictObject({
      previous: ownerSchema,
      coordinator: ownerSchema.optional(),
      candidate: ownerSchema.optional(),
    })
    .optional(),
});
type Trial = z.infer<typeof trialSchema>;

export function forkUpdateRoot(dataDir: string): string {
  return join(dataDir, "fork-update");
}

/** A booting home and a hand-installed fallback cannot offer an update to workers. */
export function committedForkForWorkers(root: string, runningBundle: string) {
  const committed = readTrial(join(root, "committed.json"));
  if (!committed || committed.bundle !== runningBundle || readTrial(join(root, "pending.json")))
    return null;
  return {
    digest: committed.digest,
    commit: committed.commit,
    version: committed.version,
    workers: committed.workers ?? [],
  };
}

function readTrial(path: string): Trial | null {
  try {
    return trialSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function sameTrial(observed: Trial | null, trial: Trial): boolean {
  return (
    observed !== null &&
    observed.id === trial.id &&
    observed.digest === trial.digest &&
    observed.commit === trial.commit &&
    observed.bundle === trial.bundle &&
    observed.version === trial.version &&
    observed.database === trial.database &&
    observed.persisted === trial.persisted &&
    observed.fallbackBundle === trial.fallbackBundle &&
    JSON.stringify(observed.workers ?? []) === JSON.stringify(trial.workers ?? [])
  );
}

async function pendingBlocks(
  path: string,
  pending: Trial | null,
  readBirth: ReadBirth,
): Promise<boolean> {
  if (!pending) return false;
  const owners = pending.owners;
  if (!owners) return true;
  if (predatesBoot(path)) return false;
  for (const owner of [owners.previous, owners.coordinator, owners.candidate]) {
    if (owner && (await readBirth(owner.pid)) === owner.birth) return true;
  }
  // Enrollment can advance while the native reader checks an earlier process.
  const current = readTrial(path);
  return current !== null && JSON.stringify(current) !== JSON.stringify(pending);
}

function writeTrial(path: string, trial: Trial): void {
  const temporary = `${path}.${randomUUID()}`;
  try {
    const file = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(file, JSON.stringify(trial));
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(temporary, path);
    syncDirectory(dirname(path));
  } finally {
    rmSync(temporary, { force: true });
  }
}

function syncDirectory(root: string): void {
  const directory = openSync(root, "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

async function waitForForkRecord(
  root: string,
  matches: () => boolean | Promise<boolean>,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const done = (error?: unknown) => {
      watcher.close();
      signal.removeEventListener("abort", abort);
      if (error === undefined) resolve();
      else reject(error);
    };
    const abort = () => done(signal.reason);
    const inspect = () => {
      void Promise.resolve()
        .then(matches)
        .then((matched) => {
          if (matched && !signal.aborted) done();
        }, done);
    };
    // Register before reading so a commit concurrent with the first read is not lost.
    const watcher = watch(root, inspect);
    watcher.on("error", done);
    signal.addEventListener("abort", abort, { once: true });
    inspect();
  });
}

function waitForTrial(root: string, path: string, trial: Trial, signal: AbortSignal) {
  return waitForForkRecord(root, () => sameTrial(readTrial(path), trial), signal);
}

/** Retains the restart claim until the launcher confirms a failed transfer was unwound. */
export function forkOwnerHandoff(
  arm: (candidate: PreparedForkUpdate) => Promise<{
    cancelAndRestore: () => Promise<void>;
    release?: () => Promise<void>;
  }>,
  restoreOwner?: () => void | Promise<void>,
) {
  let claimed = false;
  return {
    claimed: () => claimed,
    async transfer(
      candidate: PreparedForkUpdate,
      releaseOwner?: () => Promise<void>,
    ): Promise<void> {
      if (claimed) throw new Error("fork-trial-already-armed");
      claimed = true;
      const armed = await arm(candidate).catch((error: unknown) => {
        claimed = false;
        throw error;
      });
      try {
        await releaseOwner?.();
        await armed.release?.();
      } catch (error) {
        await armed.cancelAndRestore();
        await restoreOwner?.();
        claimed = false;
        throw error;
      }
    },
  };
}

/** One profile-local record is the activation pointer and the candidate's permission to recover. */
export async function armForkActivation(
  root: string,
  candidate: PreparedForkUpdate,
  owner?: number,
  readBirth: ReadBirth = readBirthOf,
) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const prior = readTrial(join(root, "committed.json"));
  const pending = join(root, "pending.json");
  const abandoned = readTrial(pending);
  // Only the current profile owner replaces an abandoned ticket. Ordinary launches just read it.
  if (await pendingBlocks(pending, abandoned, readBirth))
    throw new Error("fork-trial-already-pending");
  const trial = trialSchema.parse({
    ...candidate,
    id: randomUUID(),
    database: DATABASE_VERSION,
    persisted: PERSISTED_FORMAT_REVISION,
    ...(prior ? { fallbackBundle: prior.bundle } : {}),
    ...(owner !== undefined ? { owners: { previous: await readOwner(owner, readBirth) } } : {}),
  });
  if (abandoned) {
    if (sameTrial(prior, abandoned)) syncDirectory(root);
    rmSync(join(root, `${abandoned.id}.health.json`), { force: true });
  }
  writeTrial(pending, trial);
  return trial.id;
}

function forkActivationTrial(root: string, id: string, readBirth: ReadBirth = readBirthOf) {
  const pending = join(root, "pending.json");
  const trial = readTrial(pending);
  if (!trial || trial.id !== id) throw new Error("fork-trial-no-longer-pending");
  const active = join(root, "active.json");
  const committed = join(root, "committed.json");
  const prior = readTrial(committed);
  const published = () => sameTrial(readTrial(active), trial);
  const acknowledged = () => sameTrial(readTrial(committed), trial);
  const acknowledge = () => writeTrial(committed, trial);
  const receipt = join(root, `${trial.id}.health.json`);
  return {
    id: trial.id,
    bundle: trial.bundle,
    keepCandidateOwner: async (pid: number | undefined) => {
      if (!trial.owners) return;
      if (pid === undefined) throw new Error("fork-trial-candidate-not-started");
      const candidate = await readOwner(pid, readBirth);
      writeTrial(pending, { ...trial, owners: { ...trial.owners, candidate } });
    },
    waitForHealth: (signal: AbortSignal) => waitForTrial(root, receipt, trial, signal),
    commit: () => {
      if (!sameTrial(readTrial(receipt), trial)) throw new Error("fork-trial-health-mismatch");
      writeTrial(active, trial);
      acknowledge();
    },
    acknowledged,
    reconcileCommit: () => {
      if (acknowledged()) {
        syncDirectory(root);
        return true;
      }
      if (!published()) return false;
      syncDirectory(root);
      acknowledge();
      return true;
    },
    restorePointer: () => {
      if (!published()) return;
      if (prior) writeTrial(active, prior);
      else {
        rmSync(active);
        syncDirectory(root);
      }
    },
    /** Called after commit or after the candidate is known to have exited, never instead of either. */
    finish: () => {
      if (readTrial(pending)?.id !== trial.id) throw new Error("fork-trial-no-longer-pending");
      rmSync(receipt, { force: true });
      rmSync(pending);
    },
  };
}

function forkControlFrame(kind: "armed" | "release", id: string): string {
  // i18n-exempt: the private supervisor pipe consumes this frame; no window presents it.
  return `${kind} ${id}\n`;
}

/** A release frame is necessary but not sufficient: the owner keeps the pipe open until exit. */
async function runForkActivationOnRelease(options: {
  root: string;
  id: string;
  input: Readable;
  announce: (ready: string) => Promise<void>;
  waitForOwnerExit: () => Promise<void>;
  startCandidate: (bundle: string) => ChildProcess;
  restartPrior: () => Promise<void>;
  readBirth: ReadBirth;
}): Promise<"activated" | "restored" | "cancelled"> {
  const { root, id } = options;
  const trial = forkActivationTrial(root, id, options.readBirth);
  if (trial.acknowledged()) throw new Error("fork-trial-already-acknowledged");
  let ownerExited = false;
  try {
    await options.announce(forkControlFrame("armed", id));
    const release = forkControlFrame("release", id);
    let received = "";
    for await (const chunk of options.input) {
      received += String(chunk);
      if (!release.startsWith(received)) throw new Error("fork-trial-invalid-release");
    }
    if (received !== release) return "cancelled";
    await options.waitForOwnerExit();
    ownerExited = true;
  } finally {
    if (!ownerExited) trial.finish();
  }
  return runForkActivation(
    root,
    id,
    () => options.startCandidate(trial.bundle),
    options.restartPrior,
    undefined,
    options.readBirth,
  );
}

/** Starts the signed coordinator while the running app still owns the profile. */
export async function armPackagedForkActivation(options: {
  dataDir: string;
  executable: string;
  switchProfile: boolean;
  candidate: PreparedForkUpdate;
}): Promise<{ release: () => Promise<void>; cancelAndRestore: () => Promise<void> }> {
  const { dataDir, executable, switchProfile, candidate } = options;
  const root = forkUpdateRoot(dataDir);
  const id = await armForkActivation(root, candidate, process.pid);
  const args = [...(switchProfile ? [`--user-data-dir=${dataDir}`] : []), "fork-coordinate", id];
  const child = spawn(executable, args, {
    env: hostEnv(),
    detached: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const ready = forkControlFrame("armed", id);
  let received = "";
  let releaseRequested = false;
  const abandon = async () => {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null)
      child.kill();
    await closed;
    if (readTrial(join(root, "committed.json"))?.id === id)
      throw new Error("fork-trial-already-acknowledged");
    if (readTrial(join(root, "pending.json"))) forkActivationTrial(root, id).finish();
  };
  try {
    const deadline = AbortSignal.timeout(UPDATE_RETURN_MS);
    await new Promise<void>((resolve, reject) => {
      const disappeared = () => reject(new Error("fork-supervisor-closed-before-arming"));
      const timeout = () => reject(deadline.reason);
      const message = (chunk: Buffer) => {
        received += chunk.toString();
        if (!ready.startsWith(received)) reject(new Error("fork-supervisor-arming-mismatch"));
        else if (received === ready) resolve();
      };
      child.on("error", reject);
      child.stdin.on("error", reject);
      child.stdout.on("data", message);
      child.once("close", disappeared);
      deadline.addEventListener("abort", timeout, { once: true });
      void closed.then(() => {
        deadline.removeEventListener("abort", timeout);
        child.stdout.off("data", message);
      });
    });
  } catch (error) {
    await abandon();
    throw error;
  }
  return {
    release: async () => {
      if (releaseRequested) throw new Error("fork-supervisor-already-released");
      releaseRequested = true;
      await new Promise<void>((resolve, reject) => {
        child.stdin.write(forkControlFrame("release", id), (error) =>
          error ? reject(error) : resolve(),
        );
      });
      // The supervisor checks both EOF and parent exit; don't close stdin to send release.
      child.unref();
    },
    cancelAndRestore: abandon,
  };
}

/** Runs in the signed background executable; it never opens the profile's services. */
export async function coordinateForkActivation(options: {
  owner: number;
  id: string;
  priorExecutable: string;
  dataDir: string;
  profileArgs: readonly string[];
  input?: Readable;
  announce?: (ready: string) => Promise<void>;
  readBirth?: ReadBirth;
}): Promise<void> {
  const { owner, id, priorExecutable, dataDir, profileArgs, readBirth = readBirthOf } = options;
  const root = forkUpdateRoot(dataDir);
  const pending = join(root, "pending.json");
  const armed = readTrial(pending);
  if (
    !armed?.owners ||
    armed.id !== id ||
    armed.owners.previous.pid !== owner ||
    armed.owners.coordinator !== undefined ||
    predatesBoot(pending) ||
    (await readBirth(owner)) !== armed.owners.previous.birth
  )
    throw new Error("fork-supervisor-owner-mismatch");
  const previous = armed.owners.previous;
  const coordinator = await readOwner(process.pid, readBirth);
  const current = readTrial(pending);
  if (!sameTrial(current, armed) || current?.owners?.coordinator)
    throw new Error("fork-supervisor-owner-mismatch");
  writeTrial(pending, { ...armed, owners: { previous, coordinator } });
  const start = (executable: string, args: readonly string[]) =>
    spawn(executable, args, { env: hostEnv(), stdio: "ignore", detached: true });
  await runForkActivationOnRelease({
    root,
    id,
    input: options.input ?? process.stdin,
    announce:
      options.announce ??
      ((ready) =>
        new Promise<void>((resolve, reject) => {
          process.stdout.write(ready, (error) => (error ? reject(error) : resolve()));
        })),
    readBirth,
    waitForOwnerExit: async () => {
      const deadline = AbortSignal.timeout(UPDATE_RETURN_MS);
      while ((await readBirth(owner)) === previous.birth) {
        await delay(100, undefined, { signal: deadline });
      }
    },
    startCandidate: (bundle) =>
      start(join(bundle, "Contents", "MacOS", basename(priorExecutable)), [
        ...profileArgs,
        `--fork-trial=${id}`,
      ]),
    restartPrior: async () => {
      const child = start(priorExecutable, profileArgs);
      await once(child, "spawn");
      child.unref();
    },
  });
}

/** The launcher calls this only after the old process has closed the profile. */
export async function runForkActivation(
  root: string,
  id: string,
  startCandidate: () => ChildProcess,
  restartPrior: () => Promise<void>,
  signal?: AbortSignal,
  readBirth: ReadBirth = readBirthOf,
): Promise<"activated" | "restored"> {
  const trial = forkActivationTrial(root, id, readBirth);
  if (trial.acknowledged()) {
    trial.reconcileCommit();
    trial.finish();
    return "activated";
  }
  const watch = new AbortController();
  const cutoff = AbortSignal.timeout(UPDATE_RETURN_MS);
  const deadline = signal ? AbortSignal.any([cutoff, signal]) : cutoff;
  let child: ChildProcess | undefined;
  let exited: Promise<void> | undefined;
  let committing = false;
  try {
    deadline.throwIfAborted();
    child = startCandidate();
    const candidate = child;
    exited = new Promise<void>((resolve, reject) => {
      candidate.once("close", () => resolve());
      candidate.on("error", (error) => {
        if (candidate.pid !== undefined) reject(error);
      });
    });
    await trial.keepCandidateOwner(candidate.pid);
    await Promise.race([
      trial.waitForHealth(AbortSignal.any([deadline, watch.signal])),
      exited.then(() => {
        throw new Error("fork-trial-candidate-exited");
      }),
    ]);
    deadline.throwIfAborted();
    if (candidate.exitCode !== null || candidate.signalCode !== null)
      throw new Error("fork-trial-candidate-exited");
    committing = true;
    trial.commit();
  } catch (error) {
    try {
      if (
        committing &&
        child &&
        child.exitCode === null &&
        child.signalCode === null &&
        trial.reconcileCommit()
      ) {
        trial.finish();
        return "activated";
      }
    } catch (acknowledgmentError) {
      if (trial.acknowledged()) throw acknowledgmentError;
    }
    // A previous owner cannot reopen a profile that may have released work.
    if (trial.acknowledged()) throw error;
    if (child && exited) {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exited;
    }
    try {
      trial.restorePointer();
    } catch (restoreError) {
      // Only the acknowledged record selects a build. A failed repair of the tentative
      // pointer cannot authorize the candidate or prevent launching the exact prior app.
      console.warn("[fork-update] could not sync the restored pointer", restoreError);
    }
    trial.finish();
    await restartPrior();
    return "restored";
  } finally {
    watch.abort();
  }
  trial.finish();
  return "activated";
}

/** A stage sweep waits for the supervisor whenever an activation could still use extra bundles. */
export async function retainedForkStages(root: string): Promise<readonly string[] | null> {
  const pending = join(root, "pending.json");
  const trial = readTrial(pending);
  const committed = readTrial(join(root, "committed.json"));
  if (await pendingBlocks(pending, trial, readBirthOf)) return null;
  if (!committed) return [];
  return committed.fallbackBundle
    ? [committed.bundle, committed.fallbackBundle]
    : [committed.bundle];
}

/** Ordinary launches never recover work through a pending or merely visible activation. */
export async function forkReopenTarget(
  root: string,
  runningBundle: string,
  anchorBundle: string,
  readBirth: ReadBirth = readBirthOf,
): Promise<
  | { kind: "hold" }
  | { kind: "here" }
  | { kind: "committed"; bundle: string; commit: string; version: string }
> {
  const pending = join(root, "pending.json");
  const trial = readTrial(pending);
  const committed = readTrial(join(root, "committed.json"));
  if (await pendingBlocks(pending, trial, readBirth)) return { kind: "hold" };
  if (trial && sameTrial(committed, trial)) {
    syncDirectory(root);
    forkActivationTrial(root, trial.id).finish();
  }
  if (!committed) return { kind: runningBundle === anchorBundle ? "here" : "hold" };
  if (committed.bundle === runningBundle) return { kind: "here" };
  return {
    kind: "committed",
    bundle: committed.bundle,
    commit: committed.commit,
    version: committed.version,
  };
}

/** A candidate never opens the profile before its live coordinator records its process. */
export async function waitForForkCandidate(root: string, id: string): Promise<void> {
  const pending = join(root, "pending.json");
  const self = await readOwner(process.pid, readBirthOf);
  await waitForForkRecord(
    root,
    async () => {
      const trial = readTrial(pending);
      const coordinator = trial?.owners?.coordinator;
      if (
        !trial ||
        trial.id !== id ||
        !coordinator ||
        predatesBoot(pending) ||
        (await readBirthOf(coordinator.pid)) !== coordinator.birth
      )
        throw new Error("fork-trial-coordinator-gone");
      const latest = readTrial(pending);
      return (
        latest?.id === id &&
        latest.owners?.candidate?.pid === self.pid &&
        latest.owners.candidate.birth === self.birth
      );
    },
    AbortSignal.timeout(UPDATE_RETURN_MS),
  );
}

export function forkActivationGate(
  root: string,
  id: string,
  running: { bundle: string; commit: string; version: string },
) {
  const trial = readTrial(join(root, "pending.json"));
  if (
    !trial ||
    trial.id !== id ||
    trial.bundle !== running.bundle ||
    trial.commit !== running.commit ||
    trial.version !== running.version ||
    trial.database !== DATABASE_VERSION ||
    trial.persisted !== PERSISTED_FORMAT_REVISION
  )
    throw new Error("fork-trial-build-or-profile-mismatch");
  return async () => {
    const signal = AbortSignal.timeout(UPDATE_RETURN_MS);
    writeTrial(join(root, `${trial.id}.health.json`), trial);
    // The coordinator removes pending only after syncing the committed pointer.
    await waitForForkRecord(
      root,
      () =>
        sameTrial(readTrial(join(root, "committed.json")), trial) &&
        !readTrial(join(root, "pending.json")),
      signal,
    );
  };
}
