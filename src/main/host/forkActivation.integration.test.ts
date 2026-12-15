import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { processAlive } from "@core/helper/lock";
import { hostEnv } from "@core/hostEnv";
import { expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  armForkActivation,
  coordinateForkActivation,
  forkActivationGate,
  forkOwnerHandoff,
  forkReopenTarget,
  forkUpdateRoot,
  runForkActivation,
} from "./forkActivation";
import { installedForkUpdateDriver } from "./forkStaging";

const acknowledgmentFault = vi.hoisted(() => ({
  remaining: 0,
  directorySyncs: 0,
  afterRename: undefined as (() => void) | undefined,
  afterDirectorySync: undefined as (() => void) | undefined,
}));
vi.mock("node:fs", async (load) => {
  const original = await load<typeof import("node:fs")>();
  return {
    ...original,
    fsyncSync(fd: number) {
      if (acknowledgmentFault.directorySyncs && original.fstatSync(fd).isDirectory()) {
        acknowledgmentFault.directorySyncs -= 1;
        throw Object.assign(new Error("directory-sync-interrupted"), { code: "EIO" });
      }
      original.fsyncSync(fd);
      if (original.fstatSync(fd).isDirectory() && acknowledgmentFault.afterDirectorySync) {
        const synced = acknowledgmentFault.afterDirectorySync;
        acknowledgmentFault.afterDirectorySync = undefined;
        synced();
      }
    },
    renameSync(from: string, to: string) {
      if (to.endsWith("/committed.json") && acknowledgmentFault.remaining > 0) {
        acknowledgmentFault.remaining -= 1;
        throw Object.assign(new Error("acknowledgment-write-interrupted"), { code: "EIO" });
      }
      original.renameSync(from, to);
      if (to.endsWith("/committed.json") && acknowledgmentFault.afterRename) {
        const interrupt = acknowledgmentFault.afterRename;
        acknowledgmentFault.afterRename = undefined;
        interrupt();
        acknowledgmentFault.directorySyncs += 1;
      }
    },
  };
});

const build = {
  bundle: "/Applications/Infinitary Dev.app",
  commit: "e1a49e60785e3c57bafb1899283b77f2e7fe18fa",
  version: "0.8.19",
  digest: createHash("sha256")
    .update(readFileSync(new URL("../../../tests/fixtures/forge/measurement.zip", import.meta.url)))
    .digest("hex"),
};

// INFI-14: the selected candidate must be healthy before activation releases saved work.
it.each(["none", "before rename", "after rename"])(
  "releases startup and worker offers only after acknowledgment (interruption: %s)",
  async (fault) => {
    const dataDir = scratchDir("fork-activation-");
    const root = forkUpdateRoot(dataDir);
    const workers = ["device-mac-mini"];
    const id = await armForkActivation(root, { ...build, workers });
    const active = join(root, "active.json");
    const installer = "/Applications/Infinitary Fork.app";
    const publisher = { teamId: "B6MNS4NM69", bundleId: "com.getinfinitary.infinitary.dev" };
    const sourceFor = (bundle: string) =>
      installedForkUpdateDriver({
        dataDir,
        executable: join(bundle, "Contents/MacOS/Infinitary"),
        currentVersion: build.version,
        switchProfile: false,
        publisher,
        signal: new AbortController().signal,
      }).workerSource;
    const workerSource = sourceFor(build.bundle);
    const completeStartup = forkActivationGate(root, id, build);
    // A visible pointer without the post-sync receipt is not activation authority.
    writeFileSync(active, readFileSync(join(root, "pending.json")));
    expect(await forkReopenTarget(root, installer, installer)).toEqual({ kind: "hold" });
    expect(workerSource()).toBeNull();
    const recovery = completeStartup();
    let released = false;
    void recovery.then(() => {
      released = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const releasedOnVisiblePointer = released;
    rmSync(active);
    acknowledgmentFault.remaining = fault === "before rename" ? 1 : 0;
    const offersBeforeSync: unknown[] = [];
    let retriedSyncWithPending = false;
    if (fault === "after rename") {
      acknowledgmentFault.afterRename = () => {
        offersBeforeSync.push(workerSource());
        acknowledgmentFault.afterDirectorySync = () => {
          retriedSyncWithPending = existsSync(join(root, "pending.json"));
        };
      };
    }
    await expect(
      runForkActivation(
        root,
        id,
        () => {
          const child = spawn(process.execPath, ["-"], {
            env: hostEnv(),
            stdio: ["pipe", "ignore", "ignore"],
          });
          void recovery.then(
            () => child.stdin?.end(),
            () => child.stdin?.end(),
          );
          return child;
        },
        async () => {
          throw new Error("unexpected-fork-rollback");
        },
      ),
    ).resolves.toBe("activated");
    await recovery;
    expect(releasedOnVisiblePointer).toBe(false);
    expect(released).toBe(true);
    expect(acknowledgmentFault.remaining).toBe(0);
    expect(acknowledgmentFault.directorySyncs).toBe(0);
    if (fault === "after rename") {
      expect(offersBeforeSync).toEqual([null]);
      expect(retriedSyncWithPending).toBe(true);
    }
    expect(existsSync(join(root, "pending.json"))).toBe(false);
    expect(await forkReopenTarget(root, installer, installer)).toEqual({
      kind: "committed",
      bundle: build.bundle,
      commit: build.commit,
      version: build.version,
    });
    expect(await forkReopenTarget(root, build.bundle, installer)).toEqual({ kind: "here" });
    expect(workerSource()).toEqual({
      publisher,
      digest: build.digest,
      version: build.version,
      commit: build.commit,
      workers,
      archive: join(root, "inbox", `${build.digest}.zip`),
    });
    expect(sourceFor(installer)()).toBeNull();
    expect(JSON.parse(readFileSync(join(root, "active.json"), "utf8"))).toMatchObject({
      id,
      commit: build.commit,
      digest: build.digest,
    });
  },
);

// INFI-14: restarting keeps the working and prior copies, not every older stage.
it("sweeps only obsolete stages after the last trial finishes", async () => {
  const dataDir = scratchDir("fork-retention-");
  const root = join(dataDir, "fork-update");
  const stage = join(root, "staged");
  mkdirSync(stage, { recursive: true });
  const makeCopy = (version: string) => {
    const directory = mkdtempSync(join(stage, "candidate-"));
    const bundle = join(directory, "unpacked", "Infinitary Fork.app");
    mkdirSync(bundle, { recursive: true });
    return { directory, copy: { ...build, bundle, version } };
  };
  const obsolete = makeCopy("0.8.17");
  const fallback = makeCopy("0.8.18");
  const active = makeCopy("0.8.19");
  const queued = makeCopy("0.8.20");
  for (const { copy } of [obsolete, fallback, active]) {
    const id = await armForkActivation(root, copy);
    const recovery = forkActivationGate(root, id, copy)();
    await runForkActivation(
      root,
      id,
      () => {
        const candidate = spawn(process.execPath, ["-"], {
          env: hostEnv(),
          stdio: ["pipe", "ignore", "ignore"],
        });
        void recovery.then(
          () => candidate.stdin.end(),
          () => candidate.stdin.end(),
        );
        return candidate;
      },
      async () => {
        throw new Error("unexpected-fork-rollback");
      },
    );
    await recovery;
  }
  const prepare = () =>
    installedForkUpdateDriver({
      dataDir,
      executable: join(active.copy.bundle, "Contents/MacOS/Infinitary Fork"),
      currentVersion: active.copy.version,
      publisher: { teamId: "B6MNS4NM69", bundleId: "com.getinfinitary.infinitary.dev" },
      switchProfile: true,
      signal: new AbortController().signal,
    }).prepare();
  const pending = await armForkActivation(root, queued.copy);
  await prepare();
  for (const { directory } of [obsolete, fallback, active, queued])
    expect(existsSync(directory)).toBe(true);
  await runForkActivation(
    root,
    pending,
    () => spawn(process.execPath, ["-e", "process.exit(1)"], { env: hostEnv(), stdio: "ignore" }),
    async () => {},
  );
  await prepare();
  expect(existsSync(obsolete.directory)).toBe(false);
  expect(existsSync(queued.directory)).toBe(false);
  expect(existsSync(active.copy.bundle)).toBe(true);
  expect(existsSync(fallback.copy.bundle)).toBe(true);
});

// INFI-20: a saved profile cannot be handed to another copy until its prior owner has released it.
it.each([true, false])(
  "starts only with release plus owner exit (release: %s)",
  async (release) => {
    const dataDir = scratchDir("fork-activation-");
    const root = forkUpdateRoot(dataDir);
    const bundle = join(dataDir, "Infinitary Fork.app");
    const owner = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
      env: hostEnv(),
      stdio: ["pipe", "ignore", "ignore"],
    });
    const ownerExited = once(owner, "close");
    const input = new PassThrough();
    const watchingLiveOwner = deferred<"waiting">();
    let releaseClosed = false;
    const readBirth = async (pid: number) => {
      const observed = processAlive(pid);
      if (releaseClosed && pid === owner.pid && observed) watchingLiveOwner.resolve("waiting");
      if (pid === owner.pid) return observed ? `${pid}:1` : `${pid}:2`;
      return `${pid}:1`;
    };
    const executable = join(bundle, "Contents/MacOS/true");
    const launchRecord = `${executable}.launched`;
    try {
      await once(owner, "spawn");
      if (owner.pid === undefined) throw new Error("missing-test-owner-pid");
      const id = await armForkActivation(root, { ...build, bundle }, owner.pid, readBirth);
      mkdirSync(join(bundle, "Contents/MacOS"), { recursive: true });
      writeFileSync(
        executable,
        `#!/bin/sh\nif kill -0 ${owner.pid} 2>/dev/null; then echo live; else echo exited; fi > "$0.launched"\nexit 1\n`,
        { mode: 0o700 },
      );
      const trial = coordinateForkActivation({
        dataDir,
        id,
        owner: owner.pid,
        priorExecutable: "/usr/bin/true",
        readBirth,
        profileArgs: [],
        input,
        announce: async (ready) => {
          expect(ready).toBe(`armed ${id}\n`);
          releaseClosed = true;
          input.end(release ? `release ${id}\n` : "");
        },
      });
      try {
        const first = await Promise.race([watchingLiveOwner.promise, trial.then(() => "finished")]);
        expect(first).toBe(release ? "waiting" : "finished");
        expect(owner.exitCode).toBeNull();
        expect(existsSync(launchRecord)).toBe(false);
      } finally {
        owner.stdin.end();
        await ownerExited;
        await trial;
      }
      if (release) expect(readFileSync(launchRecord, "utf8")).toBe("exited\n");
      else expect(existsSync(launchRecord)).toBe(false);
      expect(existsSync(join(root, "pending.json"))).toBe(false);
    } finally {
      owner.stdin.end();
      await ownerExited;
    }
  },
);

// INFI-14: a lost launcher must not strand a runnable acknowledged or prior app.
it.each([false, true])("reconciles an abandoned trial (acknowledged: %s)", async (committed) => {
  const root = scratchDir("fork-abandoned-");
  const installed = "/Applications/Infinitary Fork.app";
  const owner = spawn(process.execPath, ["-e", "process.stdin.resume()"], {
    env: hostEnv(),
    stdio: ["pipe", "ignore", "ignore"],
  });
  const ownerExited = once(owner, "close");
  let abandoned: string;
  let ownerBirth = 1;
  const readBirth = async (pid: number) =>
    pid === owner.pid ? `${pid}:${ownerBirth}` : `${pid}:1`;
  try {
    await once(owner, "spawn");
    if (owner.pid === undefined) throw new Error("missing-test-owner-pid");
    abandoned = await armForkActivation(root, build, owner.pid, readBirth);
    const record = readFileSync(join(root, "pending.json"));
    writeFileSync(join(root, "active.json"), record);
    if (committed) writeFileSync(join(root, "committed.json"), record);
    expect(await forkReopenTarget(root, installed, installed, readBirth)).toEqual({ kind: "hold" });
    // The same PID may now name an unrelated process even without a reboot.
    ownerBirth = 2;
    expect(await forkReopenTarget(root, installed, installed, readBirth)).toMatchObject({
      kind: committed ? "committed" : "here",
    });
  } finally {
    owner.stdin.end();
    await ownerExited;
  }
  expect(await forkReopenTarget(root, installed, installed, readBirth)).toEqual(
    committed
      ? {
          kind: "committed",
          bundle: build.bundle,
          version: build.version,
          commit: build.commit,
        }
      : { kind: "here" },
  );
  expect(await forkReopenTarget(root, build.bundle, installed, readBirth)).toEqual({
    kind: committed ? "here" : "hold",
  });
  const next = await armForkActivation(
    root,
    { ...build, version: "0.8.20" },
    process.pid,
    readBirth,
  );
  expect(next).not.toBe(abandoned);
  expect(await forkReopenTarget(root, installed, installed, readBirth)).toEqual({ kind: "hold" });
});

// INFI-14: an incompatible migration may prevent rollback and must be refused before opening the profile.
it("refuses another build or data-format revision without acknowledging health", async () => {
  const root = scratchDir("fork-activation-");
  const id = await armForkActivation(root, build);
  expect(() =>
    forkActivationGate(root, id, { ...build, commit: "df7f49162c068ef534a0e65dc101cc5d667797e5" }),
  ).toThrow("fork-trial-build-or-profile-mismatch");
  const pending = join(root, "pending.json");
  const trial = JSON.parse(readFileSync(pending, "utf8"));
  writeFileSync(pending, JSON.stringify({ ...trial, database: trial.database + 1 }));
  expect(() => forkActivationGate(root, id, build)).toThrow("fork-trial-build-or-profile-mismatch");
  expect(existsSync(join(root, `${id}.health.json`))).toBe(false);
});

// INFI-14: the old app restores only after the failed candidate releases the profile.
it("starts the prior app only after the candidate process closes without reporting health", async () => {
  const root = scratchDir("fork-activation-");
  const id = await armForkActivation(root, build);
  let candidateClosed = false;
  let priorStarts = 0;
  await expect(
    runForkActivation(
      root,
      id,
      () => {
        // The real preparer refuses to proceed without pinned provenance and a mirror.
        const child = spawn(process.execPath, ["scripts/prepare-fork-update.ts"], {
          env: hostEnv(),
          stdio: "ignore",
        });
        child.once("close", () => {
          candidateClosed = true;
        });
        return child;
      },
      async () => {
        expect(candidateClosed).toBe(true);
        priorStarts += 1;
      },
    ),
  ).resolves.toBe("restored");
  expect(priorStarts).toBe(1);
  const installer = "/Applications/Infinitary Fork.app";
  expect(await forkReopenTarget(root, installer, installer)).toEqual({ kind: "here" });
  expect(await forkReopenTarget(root, build.bundle, installer)).toEqual({ kind: "hold" });
  expect(existsSync(join(root, "active.json"))).toBe(false);
  expect(existsSync(join(root, "pending.json"))).toBe(false);
});

// INFI-14: a candidate that misses startup health cannot keep the profile or run beside fallback.
it("reaps the unready trial process before reopening the prior app at the cutoff", async () => {
  const root = scratchDir("fork-activation-");
  const id = await armForkActivation(root, build);
  const cutoff = new AbortController();
  let stoppedBy: NodeJS.Signals | null = null;
  await expect(
    runForkActivation(
      root,
      id,
      () => {
        const child = spawn(process.execPath, ["-"], {
          env: hostEnv(),
          stdio: ["pipe", "ignore", "ignore"],
        });
        child.once("spawn", () => cutoff.abort());
        child.once("close", (_code, signal) => {
          stoppedBy = signal;
        });
        return child;
      },
      async () => {
        expect(stoppedBy).toBe("SIGKILL");
      },
      cutoff.signal,
    ),
  ).resolves.toBe("restored");
  expect(existsSync(join(root, "active.json"))).toBe(false);
});

// INFI-14: a persistently failed acknowledgment must restore the fallback without releasing work.
it.each(["acknowledgment rename", "directory sync"])(
  "restarts the prior app after candidate exit when %s still fails",
  async (fault) => {
    const root = scratchDir("fork-activation-");
    const id = await armForkActivation(root, build);
    const ticket = readFileSync(join(root, "pending.json"));
    let exited = false;
    let reopened = false;
    if (fault === "directory sync") acknowledgmentFault.directorySyncs = 3;
    else acknowledgmentFault.remaining = 2;
    await expect(
      runForkActivation(
        root,
        id,
        () => {
          const child = spawn(process.execPath, ["-"], {
            env: hostEnv(),
            stdio: ["pipe", "ignore", "ignore"],
          });
          child.once("spawn", () => writeFileSync(join(root, `${id}.health.json`), ticket));
          child.once("close", () => {
            exited = true;
          });
          return child;
        },
        async () => {
          expect(exited).toBe(true);
          expect(existsSync(join(root, "committed.json"))).toBe(false);
          expect(existsSync(join(root, "active.json"))).toBe(false);
          reopened = true;
        },
      ),
    ).resolves.toBe("restored");
    expect(reopened).toBe(true);
    expect(acknowledgmentFault.remaining).toBe(0);
    expect(existsSync(join(root, "pending.json"))).toBe(false);
    expect(acknowledgmentFault.directorySyncs).toBe(0);
  },
);

// INFI-14: a failed transfer must disarm the candidate before reopening the saved owner.
it.each(["stop", "frame"] as const)(
  "restores the prior owner after failed release: %s",
  async (failure) => {
    const events: string[] = [];
    let refuse = true;
    const handoff = forkOwnerHandoff(
      async (candidate) => {
        events.push(candidate.commit);
        return {
          release: async () => {
            events.push("release frame");
            if (refuse && failure === "frame") throw new Error("supervisor-closed-after-save");
          },
          cancelAndRestore: async () => {
            events.push("candidate disarmed");
          },
        };
      },
      () => {
        events.push("prior owner restarted");
      },
    );
    await expect(
      handoff.transfer(build, async () => {
        events.push("stop owner");
        if (failure === "stop") throw new Error("command-owner-disconnected");
      }),
    ).rejects.toThrow(
      failure === "stop" ? "command-owner-disconnected" : "supervisor-closed-after-save",
    );
    expect(handoff.claimed()).toBe(false);
    expect(events).toEqual([
      build.commit,
      "stop owner",
      ...(failure === "frame" ? ["release frame"] : []),
      "candidate disarmed",
      "prior owner restarted",
    ]);
    refuse = false;
    await expect(handoff.transfer(build)).resolves.toBeUndefined();
    expect(handoff.claimed()).toBe(true);
  },
);
