import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { createForkUpdateChecker, type PreparedForkUpdate } from "./forkUpdates";
import { createHomeUpdates } from "./homeUpdate";
import { createInstalledUpdateChecker } from "./updateChecker";
import { type CrewWorkForUpdate, createUpdateSaving } from "./updateWork";

const digestOf = (name: string) =>
  createHash("sha256")
    .update(readFileSync(new URL(`../../../tests/fixtures/forge/${name}`, import.meta.url)))
    .digest("hex");
const first: PreparedForkUpdate = {
  version: "0.8.18",
  commit: "df7f49162c068ef534a0e65dc101cc5d667797e5",
  digest: digestOf("measurement.zip"),
  bundle: "/Applications/Infinitary Dev.app",
};
const second: PreparedForkUpdate = {
  ...first,
  version: "0.8.19",
  commit: "e1a49e60785e3c57bafb1899283b77f2e7fe18fa",
  digest: digestOf("phone-logs-sample.zip"),
};

// INFI-14: wait for the Restart click on the verified copy, and never cut work to take it.
describe("a prepared fork update", () => {
  // INFI-20: a fork with no private handoff must not check or offer the upstream release.
  it("keeps an installed fork with no private driver off the public update path", async () => {
    const external: string[] = [];
    const updater = createInstalledUpdateChecker({
      app: {
        version: "0.1.30",
        packaged: true,
        platform: "darwin",
        userDataDir: "/unused",
        forkBuild: {
          forkPublisher: { teamId: "B6MNS4NM69", bundleId: "com.getinfinitary.infinitary.dev" },
        },
      },
      fetchImpl: async (input) => {
        external.push(String(input));
        throw new Error("unexpected public update request");
      },
      openExternal: (url) => {
        external.push(url);
      },
    });
    await expect(updater.checkNow()).resolves.toMatchObject({
      phase: "idle",
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: null,
    });
    await updater.openReleasePage();
    await expect(updater.install()).resolves.toMatchObject({ ok: false });
    expect(external).toEqual([]);
  });

  it("refuses a superseded button and hands only the selected bundle to the trial after saving", async () => {
    const events: string[] = [];
    let offered = first;
    const updater = createInstalledUpdateChecker({
      app: { version: "0.8.17", packaged: true, platform: "darwin", userDataDir: "/unused" },
      forkDriver: {
        prepare: async () => offered,
        activate: async (candidate) => {
          events.push(candidate.commit);
        },
      },
      openExternal: () => {},
      work: {
        save: async () => {
          events.push("Saved running work");
          return "saved";
        },
        release: () => {
          events.push("Released running work");
        },
        resuming: () => [],
      },
    });
    const originallyShown = await updater.getStatus();
    expect(originallyShown).toMatchObject({
      latestVersion: "0.8.18",
      phase: "ready",
      prepared: first.digest,
    });
    expect(events).toEqual([]);
    const remote = createHomeUpdates({ updates: updater, stops: () => ({ tasks: [], jobs: 0 }) });
    await expect(remote.install()).resolves.toMatchObject({ step: "elsewhere", offered: null });
    expect(events).toEqual([]);
    offered = second;
    await updater.checkNow();
    await expect(updater.install({ prepared: originallyShown.prepared })).resolves.toMatchObject({
      ok: false,
    });
    expect(events).toEqual([]);
    await expect(updater.install({ prepared: second.digest })).resolves.toEqual({ ok: true });
    expect(events).toEqual(["Saved running work", "e1a49e60785e3c57bafb1899283b77f2e7fe18fa"]);
  });

  it("refuses a stale worker list and saves only the displayed restart scope", async () => {
    const mini = { id: "device-mini", name: "Mac mini" };
    const studio = { id: "device-studio", name: "Mac Studio" };
    let workerList = [mini];
    const saveStarted = deferred<void>();
    const saved = deferred<"saved">();
    let holdSave = false;
    const activations: unknown[] = [];
    const updater = createForkUpdateChecker(
      "0.8.17",
      {
        prepare: async () => second,
        activate: async (candidate, _release, approved) => {
          activations.push([candidate.commit, approved]);
        },
      },
      createUpdateSaving({
        save: async () => {
          saveStarted.resolve();
          return holdSave ? saved.promise : "saved";
        },
        release: () => {},
        resuming: () => [],
      }),
      { intervalMs: 1_000, workersFor: () => workerList },
    );
    const original = await updater.checkNow();
    expect(original.restartWorkers).toEqual(["Mac mini"]);
    workerList = [{ id: "new-pairing-for-mini", name: mini.name }];
    await expect(
      updater.install({ prepared: original.prepared, restartWorkers: original.restartWorkers }),
    ).resolves.toMatchObject({ ok: false });
    workerList = [mini, studio];
    await expect(
      updater.install({ prepared: original.prepared, restartWorkers: original.restartWorkers }),
    ).resolves.toMatchObject({
      ok: false,
    });
    const current = await updater.getStatus();
    expect(current.restartWorkers).toEqual(["Mac mini", "Mac Studio"]);
    await expect(updater.install({ prepared: current.prepared })).resolves.toMatchObject({
      ok: false,
    });
    holdSave = true;
    const installing = updater.install({
      prepared: current.prepared,
      restartWorkers: current.restartWorkers,
    });
    await saveStarted.promise;
    workerList = [mini, studio, { id: "device-air", name: "MacBook Air" }];
    saved.resolve("saved");
    await expect(installing).resolves.toEqual({ ok: true });
    expect(activations).toEqual([[second.commit, ["device-mini", "device-studio"]]]);
  });

  it("keeps the staged fork after the save deadline and does not cut work or start a trial", async () => {
    const events: string[] = [];
    const work: CrewWorkForUpdate = {
      save: async ({ cut }) => {
        events.push(cut === false ? "Waited for running work" : "Cut running work");
        return "let-go";
      },
      release: () => {
        events.push("Released running work");
      },
      resuming: () => [],
    };
    const updater = createInstalledUpdateChecker({
      app: { version: "0.8.18", packaged: true, platform: "darwin", userDataDir: "/unused" },
      forkDriver: {
        prepare: async () => second,
        activate: async () => {
          events.push("Restarted");
        },
      },
      openExternal: () => {},
      work,
    });
    await updater.getStatus();
    await expect(updater.install({ prepared: second.digest })).resolves.toMatchObject({
      ok: false,
      later: true,
    });
    await expect(updater.getStatus()).resolves.toMatchObject({
      phase: "ready",
      prepared: second.digest,
    });
    expect((await updater.getStatus()).letGo).toBeUndefined();
    await expect(updater.install({ prepared: second.digest, now: true })).resolves.toMatchObject({
      ok: false,
    });
    expect(events).toEqual(["Waited for running work"]);
  });
});

// INFI-14: find later builds while open, but never activate them on a status read.
it("refreshes a staged offer after the status cache expires without restarting", async () => {
  let now = 0;
  let offered = first;
  const updater = createForkUpdateChecker(
    "0.8.17",
    {
      prepare: async () => offered,
      activate: async () => {
        throw new Error("unexpected-fork-activation");
      },
    },
    createUpdateSaving(undefined),
    { now: () => now, intervalMs: 1000 },
  );
  expect((await updater.getStatus()).prepared).toBe(first.digest);
  offered = second;
  now = 999;
  expect((await updater.getStatus()).prepared).toBe(first.digest);
  now = 1000;
  expect((await updater.getStatus()).prepared).toBe(second.digest);
});
