import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { FETCH_FORK_PATH } from "@shared/connection";
import * as m from "@shared/i18n/messages.generated";
import { PROTOCOL_VERSION } from "@shared/ipc";
import {
  FORK_WORKER_ACCEPT_ORDER,
  FORK_WORKER_TRY_ORDER,
  type ForkWorkerOffer,
  WORK_PACKAGE_COPY_CHECK,
  WORK_RESTART_ORDER,
} from "@shared/workUpdate";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import {
  BUILDER,
  bundle,
  standInBackground,
  stops,
  world,
} from "../../../tests/helpers/computerUpdateWorld";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { DeviceOutOfReachError } from "../connection/connection";
import { readInstalled, startInBackground } from "../helper/background";
import { fetchedLauncher } from "../helper/join";
import { homeDialOptions } from "../helper/route";
import { beginTrial, previousOf, trialInProgress } from "../helper/updateTrial";
import { hostEnv } from "../hostEnv";
import { claimLink, fetchFromHome } from "./dial";
import { pauseTasksFor } from "./saveThere";

vi.setConfig({ testTimeout: 10_000 });

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

describe("the signed fork over the paired connection", () => {
  // INFI-20: an older paired home must not replace an installed fork through the ordinary update order.
  it("keeps the signed fork and its connection when a home sends the legacy update order", async () => {
    const at = await world({ kept: true, fromAnotherMac: true });
    at.start({
      system: { system: "macos" },
      appVersion: "0.1.30",
      build: {
        commit: "eee45086e79c04e3539841738fba8ba969dc4de6",
        forkPublisher: { teamId: "B6MNS4NM69", bundleId: "com.getinfinitary.infinitary.dev" },
      },
    });
    await expect.poll(() => at.view()?.inReach).toBe(true);
    await expect(
      at.work.ask(at.deviceId, "fm:firstmate:update", [], { anyVersion: true }),
    ).rejects.toThrow(m.refuseNoUpdateIsAvailable());
    expect(at.kept()).toBe("the copy it kept");
    expect(at.view()?.inReach).toBe(true);
  });

  // INFI-20: an authenticated welcome is not enough to retire a fork worker's rollback copy.
  it("keeps a fork trial backup until the paired home confirms the exact attempt and build", async () => {
    const at = await world({ kept: true, fromAnotherMac: true });
    const { app } = readInstalled(at.dataDir);
    assert(app);
    const previous = previousOf(app);
    const offer = {
      attempt: randomUUID(),
      publisher: { teamId: "B6MNS4NM69", bundleId: "com.getinfinitary.infinitary.dev" },
      commit: "eee45086e79c04e3539841738fba8ba969dc4de6",
      version: "0.8.19",
      digest: createHash("sha256")
        .update(
          readFileSync(new URL("../../../tests/fixtures/forge/measurement.zip", import.meta.url)),
        )
        .digest("hex"),
    };
    cpSync(app, previous, { recursive: true });
    beginTrial(at.dataDir, app, previous, undefined, offer);
    at.start({
      system: { system: "macos" },
      appVersion: offer.version,
      build: { commit: offer.commit, forkPublisher: offer.publisher },
    });
    await expect.poll(() => at.view()?.inReach).toBe(true);
    expect(existsSync(previous)).toBe(true);
    expect(at.computers.takesNoWorkUntilUpdated(at.deviceId)).toBe(true);
    await expect(at.work.ask(at.deviceId, WORK_RESTART_ORDER, [])).rejects.toThrow(
      m.devicesForkBuildMismatch(),
    );
    await expect(
      at.work.ask(at.deviceId, FORK_WORKER_ACCEPT_ORDER, [{ ...offer, attempt: randomUUID() }]),
    ).resolves.toEqual({ accepted: false });
    await expect(
      at.work.ask(at.deviceId, FORK_WORKER_ACCEPT_ORDER, [{ ...offer, version: "0.8.18" }]),
    ).resolves.toEqual({ accepted: false });
    expect(existsSync(previous)).toBe(true);
    expect(trialInProgress(at.dataDir)).toBe(true);
    await expect(at.work.ask(at.deviceId, FORK_WORKER_ACCEPT_ORDER, [offer])).resolves.toEqual({
      accepted: true,
    });
    expect(existsSync(previous)).toBe(false);
    expect(trialInProgress(at.dataDir)).toBe(false);
  });

  // INFI-20: the worker follows a committed home and keeps its prior copy until a fresh exact hello.
  it.each(["direct", "ssh", "older contract"] as const)(
    "saves the worker before following the committed fork over %s and accepts its exact replacement",
    async (route) => {
      const staged = bundle("the verified fork candidate");
      const bytes = readFileSync(
        new URL("../../../tests/fixtures/forge/measurement.zip", import.meta.url),
      );
      const archive = join(scratchDir("infinitary-fork-transfer-"), "candidate.zip");
      writeFileSync(archive, bytes, { mode: 0o600 });
      const target = {
        publisher: { teamId: "B6MNS4NM69", bundleId: "com.getinfinitary.infinitary.dev" },
        commit: "5def3db5804c34e5a155f2b032475b2b732c58c2",
        version: "0.8.19",
        digest: createHash("sha256").update(bytes).digest("hex"),
      };
      const build = { commit: target.commit, forkPublisher: target.publisher };
      const crossMajor = route === "older contract";
      const olderContract = `${Number(PROTOCOL_VERSION.split(".")[0]) - 1}.0.0`;
      const archived = deferred<void>();
      const approved: string[] = [];
      const at = await world({
        kept: true,
        fromAnotherMac: true,
        ...(route === "ssh" ? { viaSsh: true } : {}),
        homeBuild: { app: target.version, contract: PROTOCOL_VERSION, build },
        forkWorkerTarget: () => ({ ...target, archive, workers: approved }),
        ...(crossMajor
          ? {
              pauseTasks: async (deviceId, pause) => {
                try {
                  expect(at.work.inReach(deviceId)).toBe(false);
                  await expect(
                    at.work.ask(deviceId, "inf:session:roster", []),
                  ).rejects.toBeInstanceOf(DeviceOutOfReachError);
                  return await pauseTasksFor(at.work, {
                    pauseForUpdate: async (_id, options) => {
                      assert(options?.there && options.signal);
                      expect(await options.there.save(options.signal)).toEqual({ stopped: [] });
                      return "saved";
                    },
                  })(deviceId, pause);
                } catch (error) {
                  archived.reject(error as Error);
                  throw error;
                }
              },
            }
          : {}),
      });
      const secondInvite = at.pairing.invite({ kind: "work", at: at.homeAddress });
      await at.work.settled();
      const other = await claimLink(secondInvite.link, {
        kind: "work",
        name: "Other Mac",
        user: BUILDER,
      });
      const drain = () => new Writable({ write: (_piece, _encoding, done) => done() });
      const fetchOffer = (grant: typeof at.grant, offer: ForkWorkerOffer) =>
        fetchFromHome(grant, drain(), homeDialOptions(at.dataDir, grant), {
          path: FETCH_FORK_PATH,
          body: offer,
        });
      const { context } = standInBackground(at.dataDir);
      const { app } = readInstalled(at.dataDir);
      assert(app);
      let armed: ForkWorkerOffer | undefined;
      const catchUp = route === "direct";
      if (catchUp) {
        approved.push(other.deviceId);
        const unapproved = at.start(
          {
            system: { system: "macos" },
            appVersion: "0.8.18",
            build: { ...build, commit: "eee45086e79c04e3539841738fba8ba969dc4de6" },
          },
          context,
        );
        await expect.poll(() => at.work.version(at.deviceId)?.app).toBe("0.8.18");
        await at.work.ask(at.deviceId, WORK_PACKAGE_COPY_CHECK, []);
        expect(at.crew).toEqual([]);
        expect(at.computers.forkRestartWorkers(target)).toEqual([
          { id: at.deviceId, name: "Mac mini" },
        ]);
        expect(at.kept()).toBe("the copy it kept");
        await unapproved.stop();
        await expect.poll(() => at.work.version(at.deviceId)).toBeUndefined();
      }
      if (!catchUp) approved.push(at.deviceId);
      const old = at.start(
        {
          system: { system: "macos" },
          appVersion: "0.8.18",
          ...(crossMajor ? { protocolVersion: olderContract } : {}),
          build: { ...build, commit: "eee45086e79c04e3539841738fba8ba969dc4de6" },
          forkArchive: async (_folder, offer, signal, fetch) => {
            try {
              expect(at.crew).toEqual([`paused ${at.deviceId}`]);
              expect(offer).toMatchObject(target);
              armed = offer;
              if (catchUp)
                await expect(at.computers.remove(at.deviceId)).rejects.toThrow(
                  m.devicesRestartBusy({ device: "Mac mini" }),
                );
              await expect(fetchOffer(other, offer)).rejects.toThrow("404");
              await expect(
                fetchOffer(at.grant, { ...offer, attempt: randomUUID() }),
              ).rejects.toThrow("404");
              const beforeFetch = at.forwardedDials();
              const parts: Buffer[] = [];
              await fetch(
                new Writable({
                  write: (piece: Buffer, _encoding, done) => {
                    parts.push(piece);
                    done();
                  },
                }),
                signal,
              );
              expect(Buffer.concat(parts)).toEqual(bytes);
              if (beforeFetch !== undefined) expect(at.forwardedDials()).toBe(beforeFetch + 1);
              archived.resolve();
              return { bundle: staged, drop: async () => {} };
            } catch (error) {
              archived.reject(error as Error);
              throw error;
            }
          },
        },
        context,
      );
      let explicit: ReturnType<typeof at.computers.update> | undefined;
      if (catchUp) {
        await expect.poll(() => at.view()?.forkCatchUp?.version).toBe(target.version);
        const approval = at.view()?.forkCatchUp;
        assert(approval);
        await expect(at.computers.update(at.deviceId)).rejects.toThrow(
          m.devicesForkBuildMismatch(),
        );
        await expect(
          at.computers.update(other.deviceId, { forkCatchUp: approval.token }),
        ).rejects.toThrow();
        await expect(
          at.computers.update(at.deviceId, { forkCatchUp: target.digest }),
        ).rejects.toThrow();
        at.pairing.removeWhenBack(at.deviceId, true);
        await expect(
          Promise.race([
            at.computers.update(at.deviceId, { forkCatchUp: approval.token }),
            archived.promise.then(() => "started an archive transfer"),
          ]),
        ).rejects.toThrow(m.refuseNoUpdateIsAvailable());
        expect(at.crew).toEqual([]);
        at.pairing.removeWhenBack(at.deviceId, false);
        explicit = at.computers.update(at.deviceId, { forkCatchUp: approval.token });
      }
      await archived.promise;
      expect(await old.ended).toBe("updated");
      expect(existsSync(previousOf(app))).toBe(true);
      at.start({ system: { system: "macos" }, appVersion: target.version, build }, context);
      await expect.poll(() => at.crew).toEqual([`paused ${at.deviceId}`, `resumed ${at.deviceId}`]);
      await explicit;
      expect(at.kept()).toBe("the verified fork candidate");
      expect(existsSync(previousOf(app))).toBe(false);
      expect(at.computers.takesNoWorkUntilUpdated(at.deviceId)).toBe(false);
      assert(armed);
      await expect(fetchOffer(at.grant, armed)).rejects.toThrow("404");
    },
  );

  // INFI-20: the first updater-enabled hand install starts the worker without a privately kept copy.
  it.each(["accepted", "rolled back"])(
    "keeps a runnable hand-installed worker until its first update is %s",
    async (outcome) => {
      const installed = bundle("the original hand install", "Infinitary Fork");
      const candidate = bundle("the verified candidate", "Infinitary Fork");
      const launcher = fetchedLauncher(installed);
      assert(launcher);
      writeFileSync(launcher.executable, '#!/bin/sh\nprintf "original worker\\n"\n', {
        mode: 0o755,
      });
      const offer = {
        attempt: randomUUID(),
        publisher: { teamId: "B6MNS4NM69", bundleId: "com.getinfinitary.infinitary.dev" },
        commit: "5def3db5804c34e5a155f2b032475b2b732c58c2",
        version: "0.8.19",
        digest: createHash("sha256")
          .update(readFileSync(join(candidate, "Contents/Resources/marker")))
          .digest("hex"),
      };
      const at = await world({ background: false, fromAnotherMac: true });
      const { context, asked, refuseNextBootstrap } = standInBackground(at.dataDir);
      const dev = { ...context, flavor: "dev", spelling: "inf" } as const;
      expect(await startInBackground(dev, { launcher, app: null, env: {} })).toBe("running");
      const prior = readInstalled(at.dataDir);
      const service = prior.service;
      assert(service);
      const originalAgent = readFileSync(service.file);
      // A first attempt can stop after taking the snapshot, before it writes a trial.
      const abandoned = join(at.dataDir, "app", "before-update-fork-Y8Au3c");
      mkdirSync(abandoned, { recursive: true });
      cpSync(service.file, join(abandoned, `0-${service.label}.plist`));
      cpSync(join(at.dataDir, "installed.json"), join(abandoned, "1-installed.json"));
      const old = at.start(
        {
          system: { system: "macos" },
          appVersion: "0.8.18",
          build: {
            commit: "eee45086e79c04e3539841738fba8ba969dc4de6",
            forkPublisher: offer.publisher,
          },
          trialSeconds: 2,
          forkArchive: async (_folder, requested) => {
            expect(requested).toEqual(offer);
            return { bundle: candidate, drop: async () => {} };
          },
        },
        dev,
      );
      await expect.poll(() => at.view()?.inReach).toBe(true);
      await expect(at.work.ask(at.deviceId, FORK_WORKER_TRY_ORDER, [offer])).resolves.toEqual({
        restarts: true,
      });
      expect(await old.ended).toBe("updated");
      expect(existsSync(abandoned)).toBe(false);
      const kept = readInstalled(at.dataDir).app;
      assert(kept);
      expect(kept).not.toBe(installed);
      expect(readFileSync(service.file, "utf8")).toContain(fetchedLauncher(kept)?.executable);
      const loadService = `bootstrap gui/${dev.uid} ${service.file}`;
      await expect.poll(() => asked().filter((call) => call === loadService)).toHaveLength(2);
      const pending = join(at.dataDir, "app", "trial.json");
      const trial = JSON.parse(readFileSync(pending, "utf8")) as { id: string; previous: string };
      expect(existsSync(trial.previous)).toBe(true);
      if (outcome === "accepted") {
        at.start(
          {
            system: { system: "macos" },
            appVersion: offer.version,
            build: { commit: offer.commit, forkPublisher: offer.publisher },
          },
          dev,
        );
        await expect
          .poll(() => at.work.version(at.deviceId))
          .toMatchObject({
            build: { commit: offer.commit },
            forkTrialPending: true,
          });
        await expect(at.work.ask(at.deviceId, FORK_WORKER_ACCEPT_ORDER, [offer])).resolves.toEqual({
          accepted: true,
        });
        expect(readInstalled(at.dataDir).app).toBe(kept);
      } else {
        const recover = () =>
          spawnSync("/bin/sh", [join(at.dataDir, "app", `${trial.id}.rollback.sh`)], {
            encoding: "utf8",
            env: hostEnv(),
          });
        // The rollback's reload asks launchd twice, so both asks are refused.
        refuseNextBootstrap(2);
        expect(recover().status).not.toBe(0);
        expect(trialInProgress(at.dataDir)).toBe(true);
        expect(readFileSync(join(trial.previous, `0-${service.label}.plist`))).toEqual(
          originalAgent,
        );
        expect(readInstalled(at.dataDir)).toEqual(prior);
        expect(recover().status).toBe(0);
        expect(readInstalled(at.dataDir)).toEqual(prior);
        expect(readFileSync(service.file)).toEqual(originalAgent);
        expect(existsSync(kept)).toBe(false);
      }
      expect(existsSync(trial.previous)).toBe(false);
      expect(trialInProgress(at.dataDir)).toBe(false);
      const restored = spawnSync(launcher.executable, [], { encoding: "utf8", env: hostEnv() });
      expect(restored.status).toBe(0);
      expect(restored.stdout).toBe("original worker\n");
    },
  );

  // INFI-20: an unacknowledged fork worker restores only its own saved app.
  it.each(["expiry", "missing app", "restart refused", "acknowledgment interrupted"])(
    "finishes fork worker recovery without the original process (%s)",
    async (state) => {
      const staged = bundle("the verified fork candidate");
      const offer = {
        attempt: randomUUID(),
        publisher: { teamId: "B6MNS4NM69", bundleId: "com.getinfinitary.infinitary.dev" },
        commit: "5def3db5804c34e5a155f2b032475b2b732c58c2",
        version: "0.8.19",
        digest: createHash("sha256")
          .update(readFileSync(join(staged, "Contents", "Resources", "marker")))
          .digest("hex"),
      };
      const at = await world({ kept: true, fromAnotherMac: true });
      const { context, asked, refuseNextKickstart, trialDuringBootstrap } = standInBackground(
        at.dataDir,
      );
      const { app } = readInstalled(at.dataDir);
      assert(app);
      const before = at.start(
        {
          system: { system: "macos" },
          appVersion: "0.8.18",
          build: {
            commit: "eee45086e79c04e3539841738fba8ba969dc4de6",
            forkPublisher: offer.publisher,
          },
          trialSeconds: 2,
          forkArchive: async (folder, pinned, signal) => {
            expect(folder).toBe(at.dataDir);
            expect(pinned).toEqual(offer);
            signal.throwIfAborted();
            return { bundle: staged, drop: async () => {} };
          },
        },
        context,
      );
      await expect.poll(() => at.view()?.inReach).toBe(true);
      await expect(at.work.ask(at.deviceId, FORK_WORKER_TRY_ORDER, [offer])).resolves.toEqual({
        restarts: true,
      });
      expect(await before.ended).toBe("updated");
      expect(at.kept()).toBe("the verified fork candidate");
      expect(readFileSync(join(previousOf(app), "Contents/Resources/marker"), "utf8").trim()).toBe(
        "the copy it kept",
      );
      const appDir = join(at.dataDir, "app");
      const agents = join(context.homeDir, "Library", "LaunchAgents");
      const trial = JSON.parse(readFileSync(join(appDir, "trial.json"), "utf8")) as { id: string };
      const service = readInstalled(at.dataDir).service;
      assert(service);
      const recovery = join(appDir, `${trial.id}.rollback.sh`);
      const plist = join(agents, `${service.label}.rollback-${trial.id}.plist`);
      expect(asked()).toContain(`bootstrap gui/${context.uid} ${plist}`);
      expect(trialDuringBootstrap()).toBe(false);
      expect(existsSync(plist)).toBe(true);
      const claim = join(appDir, `trial.json.${trial.id}`);
      const kickstart = `kickstart -k gui/${context.uid}/${service.label}`;
      if (state === "missing app") {
        renameSync(claim, `${claim}.going`);
        renameSync(app, `${app}.failed`);
      }
      if (state === "acknowledgment interrupted") renameSync(claim, `${claim}.ending`);
      const recover = () => spawnSync("/bin/sh", [recovery], { encoding: "utf8", env: hostEnv() });
      if (state === "restart refused") {
        refuseNextKickstart();
        expect(recover().status).toBe(113);
        expect(trialInProgress(at.dataDir)).toBe(true);
        expect(existsSync(plist)).toBe(true);
        expect(at.kept()).toBe("the copy it kept");
      }
      const recovered = recover();
      expect(recovered.stderr).toBe("");
      expect(recovered.status).toBe(0);
      const acknowledged = state === "acknowledgment interrupted";
      expect(asked().filter((line) => line === kickstart)).toHaveLength(
        acknowledged ? 0 : state === "restart refused" ? 2 : 1,
      );
      expect(at.kept()).toBe(acknowledged ? "the verified fork candidate" : "the copy it kept");
      expect(existsSync(previousOf(app))).toBe(false);
      expect(trialInProgress(at.dataDir)).toBe(false);
      expect(existsSync(plist)).toBe(false);
      expect(existsSync(`${app}.failed`)).toBe(false);
    },
  );
});
