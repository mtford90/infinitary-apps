import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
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
import { dirname, join } from "node:path";
import { DATABASE_VERSION } from "@core/storage/db";
import { PERSISTED_FORMAT_REVISION } from "@core/storage/savedDataCompatibility";
import type { PreparedForkUpdate } from "@core/update/forkUpdates";
import { UPDATE_RETURN_MS } from "@shared/workUpdate";
import { z } from "zod";

const trialSchema = z.strictObject({
  id: z.uuid(),
  bundle: z.string().min(1),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  version: z.string().min(1),
  database: z.number().int().positive(),
  persisted: z.number().int().positive(),
});
type Trial = z.infer<typeof trialSchema>;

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
    observed.persisted === trial.persisted
  );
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
    const parent = openSync(dirname(path), "r");
    try {
      fsyncSync(parent);
    } finally {
      closeSync(parent);
    }
  } finally {
    rmSync(temporary, { force: true });
  }
}

async function waitForTrial(
  root: string,
  path: string,
  trial: Trial,
  signal: AbortSignal,
): Promise<void> {
  const matches = () => sameTrial(readTrial(path), trial);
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
      try {
        if (matches()) done();
      } catch (error) {
        done(error);
      }
    };
    // Register before reading so a commit concurrent with the first read is not lost.
    const watcher = watch(root, inspect);
    watcher.on("error", done);
    signal.addEventListener("abort", abort, { once: true });
    inspect();
  });
}

/** One profile-local record is the activation pointer and the candidate's permission to recover. */
export async function armForkActivation(root: string, candidate: PreparedForkUpdate) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const trial = trialSchema.parse({
    ...candidate,
    id: randomUUID(),
    database: DATABASE_VERSION,
    persisted: PERSISTED_FORMAT_REVISION,
  });
  const pending = join(root, "pending.json");
  // The old app still holds its profile lock here. A surviving pending trial must be reconciled,
  // not replaced with another attempt that could still be opening the same profile.
  if (readTrial(pending)) throw new Error("fork-trial-already-pending");
  writeTrial(pending, trial);
  return trial.id;
}

function forkActivationTrial(root: string, id: string) {
  const pending = join(root, "pending.json");
  const trial = readTrial(pending);
  if (!trial || trial.id !== id) throw new Error("fork-trial-no-longer-pending");
  const active = join(root, "active.json");
  const receipt = join(root, `${trial.id}.health.json`);
  return {
    id: trial.id,
    waitForHealth: (signal: AbortSignal) => waitForTrial(root, receipt, trial, signal),
    commit: () => {
      if (!sameTrial(readTrial(receipt), trial)) throw new Error("fork-trial-health-mismatch");
      writeTrial(active, trial);
      writeTrial(join(root, "committed.json"), trial);
    },
    committed: () => sameTrial(readTrial(active), trial),
    /** Called after commit or after the candidate is known to have exited, never instead of either. */
    finish: () => {
      if (readTrial(pending)?.id !== trial.id) throw new Error("fork-trial-no-longer-pending");
      rmSync(receipt, { force: true });
      rmSync(pending);
    },
  };
}

/** The launcher calls this only after the old process has closed the profile. */
export async function runForkActivation(
  root: string,
  id: string,
  startCandidate: () => ChildProcess,
  restartPrior: () => Promise<void>,
  signal?: AbortSignal,
): Promise<"activated" | "restored"> {
  const trial = forkActivationTrial(root, id);
  if (trial.committed()) throw new Error("fork-trial-already-committed");
  const watch = new AbortController();
  const cutoff = AbortSignal.timeout(UPDATE_RETURN_MS);
  const deadline = signal ? AbortSignal.any([cutoff, signal]) : cutoff;
  let child: ChildProcess | undefined;
  let exited: Promise<void> | undefined;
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
    await Promise.race([
      trial.waitForHealth(AbortSignal.any([deadline, watch.signal])),
      exited.then(() => {
        throw new Error("fork-trial-candidate-exited");
      }),
    ]);
    deadline.throwIfAborted();
    if (candidate.exitCode !== null || candidate.signalCode !== null)
      throw new Error("fork-trial-candidate-exited");
    trial.commit();
  } catch (error) {
    // An uncertain outcome after the pointer rename is never permission to reopen the prior build.
    if (trial.committed()) throw error;
    if (child && exited) {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exited;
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
    await waitForTrial(root, join(root, "committed.json"), trial, signal);
  };
}
