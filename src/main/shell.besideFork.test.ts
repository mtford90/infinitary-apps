import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { CONTRACT_CHANGES } from "@core/connection/contractChanges";
import { createKeyIdentity } from "@core/devices/identity";
import { createInstalledUpdateChecker } from "@core/update/updateChecker";
import { createUpdateHold, crewWorkHeldThere } from "@core/update/updateHold";
import { parsePairingLink } from "@shared/devices";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { FORK_WORKER_TRY_ORDER, forkWorkerOrders } from "@shared/workUpdate";
import { afterEach, assert, expect, it } from "vitest";
import { besideShell, commandRun } from "../../tests/helpers/besideShell";
import { homeAt, shown, stops } from "../../tests/helpers/computersHome";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { stopEachTest } from "../../tests/helpers/shellStandIns";
import { armForkActivation, forkUpdateRoot } from "./host/forkActivation";
import { installedForkHome } from "./host/forkStaging";

stopEachTest();
afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop();
});

const build = {
  forkPublisher: { teamId: "DEVTEAM123", bundleId: "com.getinfinitary.infinitary.dev" },
  commit: "df7f49162c068ef534a0e65dc101cc5d667797e5",
};
const version = "0.8.18";
const digest = (file: string) =>
  createHash("sha256")
    .update(readFileSync(new URL(`../../tests/fixtures/forge/${file}`, import.meta.url)))
    .digest("hex");

function workers({ pairing, connection }: ReturnType<typeof homeAt>) {
  const joinWorker = (name: string) => {
    const { link } = pairing.invite({ kind: "work", command: "another-mac" });
    const joined = pairing.claim(
      { code: parsePairingLink(link).code, kind: "work", name, user: { name: "sam", uid: 501 } },
      shown(createKeyIdentity(name), "::ffff:192.168.65.2"),
    );
    assert(joined.ok);
    return joined.grant.deviceId;
  };
  const online = (deviceId: string, stock = false) => {
    pairing.noteSystem(deviceId, { system: "macos" });
    connection.tell({ deviceId, contact: "in-reach" });
    connection.tellVersion(deviceId, {
      app: version,
      ...(stock ? {} : { build }),
      contract: PROTOCOL_VERSION,
      takesWork: true,
      changes: CONTRACT_CHANGES.names,
    });
  };
  return { joinWorker, online };
}

// INFI-239: the normal window has no core. Its visible Restart must bind the command's live pairings.
it("takes only the shown fork and paired Macs through the command door before saving", async () => {
  const home = homeAt("192.168.65.2", { app: version, contract: PROTOCOL_VERSION, build });
  const { computers, connection, deviceId: mini } = home;
  const { joinWorker, online } = workers(home);
  online(mini);
  const studio = joinWorker("Mac Studio");
  online(studio);
  online(joinWorker("MacBook Air"), true);
  const saved: (false | undefined)[] = [];
  const activated: [string, readonly string[] | undefined][] = [];
  const command = commandRun();
  command.there.hold = createUpdateHold(
    {
      save: async ({ cut }) => {
        saved.push(cut);
        return "saved";
      },
      release: () => {},
      resuming: () => [],
    },
    () => {},
    (target) => computers.forkRestartWorkers(target),
  );
  await command.open().settled();
  const dataDir = scratchDir("fork-beside-");
  let candidate = {
    version: "0.8.19",
    commit: "e1a49e60785e3c57bafb1899283b77f2e7fe18fa",
    digest: digest("measurement.zip"),
    bundle: join(dataDir, "Infinitary Dev.app"),
  };
  let removeAtSave = false;
  const updates = createInstalledUpdateChecker({
    app: { packaged: true, platform: "darwin", version, userDataDir: dataDir, forkBuild: build },
    forkDriver: {
      prepare: async () => candidate,
      activate: async (selected, _release, workers) => {
        activated.push([selected.digest, workers]);
      },
    },
    openExternal: () => {},
    work: crewWorkHeldThere((...args) => {
      if (removeAtSave && args[0] === "save") connection.tellVersion(studio, null);
      return at.shell.dispatch("inf:update:hold", args);
    }),
  });
  const at = besideShell(command.doorDir, { installsUpdates: true, starts: true, updates });
  await at.start();
  expect(at.shell.core()).toBeNull();
  const read = async () => {
    const status = await at.shell.dispatch("inf:update:status", []);
    const { prepared, restartWorkers } = status;
    return { prepared, restartWorkers };
  };
  const install = (scope: Awaited<ReturnType<typeof read>>) =>
    at.shell.dispatch("inf:update:install", [scope]);
  const first = await read();
  const names = new Map([
    [mini, "Mac mini"],
    [studio, "Mac Studio"],
  ]);
  const order = [mini, studio].sort((a, b) => a.localeCompare(b));
  expect(first.restartWorkers).toEqual(order.map((id) => names.get(id)));
  await expect(install({ ...first, restartWorkers: [] })).resolves.toMatchObject({ ok: false });
  candidate = { ...candidate, digest: digest("phone-logs-sample.zip") };
  await at.shell.dispatch("inf:update:check", []);
  await expect(install(first)).resolves.toMatchObject({ ok: false });
  const second = await read();
  // The worker leaves after the window has checked the click but before the command gets the save.
  removeAtSave = true;
  await expect(install(second)).resolves.toMatchObject({ ok: false });
  removeAtSave = false;
  expect((await read()).restartWorkers).toEqual(["Mac mini"]);
  connection.tell({ deviceId: studio, contact: "gone" });
  await computers.remove(studio, "now");
  const replacement = joinWorker("Mac Studio");
  online(replacement);
  await expect(install(second)).resolves.toMatchObject({ ok: false });
  expect(saved).toEqual([]);
  expect(activated).toEqual([]);
  const current = await read();
  await expect(install(current)).resolves.toEqual({ ok: true });
  expect(saved).toEqual([false]);
  expect(activated).toEqual([
    [candidate.digest, [mini, replacement].sort((a, b) => a.localeCompare(b))],
  ]);
});

// INFI-239: after reopening, the command serves the committed archive without owning an installer.
it("keeps the approved build for the background home and offers a missed Mac its own catch-up", async () => {
  const dataDir = scratchDir("fork-reopen-");
  const root = forkUpdateRoot(dataDir);
  const candidate = {
    version: "0.8.19",
    commit: "e1a49e60785e3c57bafb1899283b77f2e7fe18fa",
    digest: digest("measurement.zip"),
    bundle: join(root, "staged", "candidate-abc123", "unpacked", "Infinitary Dev.app"),
  };
  const options = {
    dataDir,
    windowless: true,
    executable: join(candidate.bundle, "Contents/MacOS/Infinitary"),
    currentVersion: candidate.version,
    switchProfile: false,
    signal: new AbortController().signal,
  };
  const reopen = () => installedForkHome({ ...options, publisher: build.forkPublisher });
  let command = reopen();
  expect(command.driver).toBeUndefined();
  assert(command.workerSource);
  const home = homeAt(
    "192.168.65.2",
    {
      app: candidate.version,
      contract: PROTOCOL_VERSION,
      build: { ...build, commit: candidate.commit },
    },
    { forkWorkerTarget: () => command.workerSource?.() ?? null },
  );
  const { computers, connection, deviceId } = home;
  const { joinWorker, online } = workers(home);
  const approved = [joinWorker("Mac Studio"), joinWorker("MacBook Pro")];
  await armForkActivation(root, { ...candidate, workers: approved });
  const pending = join(root, "pending.json");
  const inbox = join(root, "inbox");
  mkdirSync(inbox, { mode: 0o700 });
  const archive = join(inbox, `${candidate.digest}.zip`);
  copyFileSync(new URL("../../tests/fixtures/forge/measurement.zip", import.meta.url), archive);
  expect(command.workerSource()).toBeNull();
  renameSync(pending, join(root, "committed.json"));
  command = reopen();
  const { workerSource } = command;
  assert(workerSource);
  expect(workerSource()).toEqual({
    publisher: build.forkPublisher,
    commit: candidate.commit,
    version: candidate.version,
    digest: candidate.digest,
    archive,
    workers: approved,
  });
  const transfers: [string, string | null, string | null][] = [];
  connection.link.ask = async (id, channel, args) => {
    if (channel !== FORK_WORKER_TRY_ORDER) throw new Error(channel);
    const [offer] = forkWorkerOrders[channel].request.parse(args);
    const file = computers.forkArchiveFor(id, offer);
    transfers.push([
      id,
      file && createHash("sha256").update(readFileSync(file)).digest("hex"),
      computers.forkArchiveFor(deviceId, offer),
    ]);
    return { restarts: false };
  };
  online(deviceId);
  for (const id of approved) online(id);
  await expect.poll(() => transfers.length).toBe(2);
  expect(transfers).toEqual(approved.map((id) => [id, candidate.digest, null]));
  const missed = computers.list().find((row) => row.id === deviceId);
  expect(missed?.forkCatchUp).toMatchObject({ version: candidate.version });
  expect(installedForkHome({ ...options, publisher: undefined })).toEqual({});
  expect(
    installedForkHome({ ...options, publisher: build.forkPublisher, windowless: false }).driver,
  ).toBeDefined();
});
