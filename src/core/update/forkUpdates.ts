import { createHash } from "node:crypto";
import * as m from "@shared/i18n/messages.generated";
import type { UpdateStatus } from "@shared/update";
import { UPDATE_LATER, UPDATE_PROBLEMS } from "@shared/updateWords";
import type { UpdateChecker } from "./updateChecker";
import type { UpdateSaving } from "./updateWork";

/** Only the private artifact verifier creates a ready candidate. */
export type PreparedForkUpdate = Readonly<{
  version: string;
  commit: string;
  digest: string;
  bundle: string;
  workers?: readonly string[];
}>;

export type ForkUpdateDriver = {
  /** Retains the last verified stage if a newer artifact cannot be prepared. Never replaces the running app. */
  prepare: () => Promise<PreparedForkUpdate | null>;
  /** Arms the launcher while the prior owner is still available; the trial waits for clean release. */
  activate: (
    candidate: PreparedForkUpdate,
    releaseOwner?: () => Promise<void>,
    workers?: readonly string[],
  ) => Promise<void>;
};

export function createForkUpdateChecker(
  version: string,
  driver: ForkUpdateDriver | undefined,
  saving: UpdateSaving,
  refresh: {
    intervalMs: number;
    now?: () => number;
    workersFor?: (candidate: PreparedForkUpdate) => readonly { id: string; name: string }[];
  },
): UpdateChecker {
  let ready: PreparedForkUpdate | null = null;
  let checking: Promise<UpdateStatus> | undefined;
  let installing = false;
  const now = refresh.now ?? Date.now;
  let checkedAt: number | undefined;
  let problem: string | undefined;

  function confirmation(candidate: PreparedForkUpdate) {
    const workers = [...(refresh.workersFor?.(candidate) ?? [])].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    const token = workers.length
      ? createHash("sha256")
          .update(JSON.stringify([candidate.digest, workers.map(({ id, name }) => [id, name])]))
          .digest("hex")
      : candidate.digest;
    return { token, workers };
  }

  function status(): UpdateStatus {
    const work = saving.status();
    const confirm = ready && confirmation(ready);
    return {
      currentVersion: version,
      channel: "stable",
      latestVersion: ready?.version ?? null,
      updateAvailable: ready !== null,
      releaseUrl: null,
      upgradeCommand: "",
      phase: installing ? "installing" : ready ? "ready" : problem ? "error" : "idle",
      ...(confirm
        ? {
            prepared: confirm.token,
            ...(confirm.workers.length
              ? { restartWorkers: confirm.workers.map(({ name }) => name) }
              : {}),
            install: { asksPassword: false, restarts: true },
          }
        : {}),
      ...(work ? { work } : {}),
      ...(problem ? { problem } : {}),
    };
  }

  function check(): Promise<UpdateStatus> {
    if (!driver || installing) return Promise.resolve(status());
    if (checking) return checking;
    checking = Promise.resolve()
      .then(() => driver.prepare())
      .then(
        (candidate) => {
          ready = candidate;
          problem = undefined;
          checkedAt = now();
        },
        () => {
          checkedAt = now();
          problem = UPDATE_PROBLEMS.checkFailed;
        },
      )
      .then(() => status())
      .finally(() => {
        checking = undefined;
      });
    return checking;
  }

  return {
    getStatus: async () =>
      installing || (checkedAt !== undefined && now() - checkedAt < refresh.intervalMs)
        ? status()
        : check(),
    checkNow: check,
    openReleasePage: async () => {},
    install: async (options) => {
      const candidate = ready;
      const confirm = candidate && confirmation(candidate);
      if (
        !driver ||
        installing ||
        checking ||
        !candidate ||
        !confirm ||
        options?.prepared !== confirm.token ||
        JSON.stringify(options.restartWorkers ?? []) !==
          JSON.stringify(confirm.workers.map(({ name }) => name)) ||
        options.now
      )
        return { ok: false, problem: m.refuseNoUpdateIsAvailable() };
      installing = true;
      problem = undefined;
      let workSaved = false;
      try {
        // INFI-14: a fork restart never cuts running work to take the update.
        workSaved = await saving.save({ cut: false });
        if (!workSaved) return { ok: false, later: true, problem: UPDATE_LATER };
        if (confirm.workers.length)
          await driver.activate(
            candidate,
            undefined,
            confirm.workers.map(({ id }) => id),
          );
        else await driver.activate(candidate);
        ready = null;
        return { ok: true };
      } catch {
        if (workSaved) saving.release();
        problem = UPDATE_PROBLEMS.staged;
        return { ok: false, problem };
      } finally {
        installing = false;
      }
    },
    later: async () => {
      saving.later();
      return status();
    },
  };
}
