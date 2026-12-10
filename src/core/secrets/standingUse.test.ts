import { realpathSync } from "node:fs";
import { secretHistorySchema } from "@shared/secrets";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { ProtectedSecrets } from "./protected";
import { clearRecovery, openRecovery, type RecoveryFiles } from "./recoveryArchive";
import { SecretRequests } from "./requests";

// INFI-7: the protected command checks the home's live project, not the
// caller's folder or label, and a replacement ends a standing approval.
describe("standing approval at the protected command boundary", () => {
  it("offers a candidate only while its shown request, project and credential stay current", async () => {
    let project = "project-website";
    const backend = await ProtectedSecrets.open({
      dir: scratchDir("standing-candidate-owner-"),
      custody: disposableCustody(),
      authentication: { available: async () => true, confirm: async () => true },
      environment: hostEnv,
      initialize: true,
      projectForUse: (task) =>
        task === "deploy-task" ? { id: project, name: "Website" } : undefined,
    });
    const entry = await backend.putSecret(
      "staging-deploy",
      "Staging deploy token",
      Buffer.from("invented-staging-deploy-token"),
      { discoverable: true },
    );
    if (!entry) throw new Error("Credential was not saved");
    const requests = new SecretRequests(backend);
    const receipt = await requests.inject(
      {
        id: "candidate",
        reason: "Check staging",
        env: { STAGING_DEPLOY_TOKEN: entry.ref },
        argv: ["/usr/bin/true"],
        cwd: realpathSync(scratchDir("standing-candidate-project-")),
      },
      { task: "deploy-task" },
    );
    expect(receipt.state).toBe("waiting");
    expect(await backend.standingCandidate(receipt.request, entry.ref)).toEqual({
      project: { id: project, name: "Website" },
      record: { ref: entry.ref, revision: entry.revision },
    });
    expect(await backend.standingCandidate(receipt.request, "another-secret")).toBeUndefined();
    project = "project-other";
    expect(await backend.standingCandidate(receipt.request, entry.ref)).toBeUndefined();
    project = "project-website";
    await backend.putSecret(entry.ref, entry.label, Buffer.from("invented-replacement-token"), {
      discoverable: true,
    });
    expect(await backend.standingCandidate(receipt.request, entry.ref)).toBeUndefined();
    await requests.cancel(receipt.request);
  });

  it("rechecks the project and credential revision without changing legacy uses", async () => {
    let project = "project-website";
    const dir = scratchDir("standing-use-owner-");
    const custody = disposableCustody();
    const backend = await ProtectedSecrets.open({
      dir,
      custody,
      authentication: { available: async () => true, confirm: async () => true },
      environment: hostEnv,
      initialize: true,
      beforeStandingRules: () => {},
      projectForUse: (task) =>
        task === "deploy-task" && project ? { id: project, name: "Website" } : undefined,
    });
    const entry = await backend.putSecret(
      "staging-deploy",
      "Staging deploy token",
      Buffer.from("invented-staging-deploy-token"),
      { discoverable: true },
    );
    if (!entry) throw new Error("Credential was not saved");
    const proposal = backend.proposeAuthority(
      {
        rules: [
          {
            id: "staging-project",
            effect: "allow",
            secret: entry.ref,
            scope: { kind: "project", project, revision: entry.revision },
          },
        ],
        devices: [],
      },
      backend.authority(),
    );
    if (!proposal) throw new Error("Authority unavailable");
    const proof = await backend.confirmAuthority(
      proposal.digest,
      Date.now() + 300_000,
      "Approve the staging credential for this project",
    );
    expect(await backend.saveAuthority(proposal.authority, proof)).toBe("stored");
    const cwd = realpathSync(scratchDir("standing-use-project-"));
    const input = { env: { STAGING_DEPLOY_TOKEN: entry.ref }, argv: ["/usr/bin/true"], cwd };
    const asker = { task: "deploy-task" };
    expect(await backend.check(input, asker)).toMatchObject({ decision: "allow" });
    const reopened = await ProtectedSecrets.open({
      dir,
      custody,
      authentication: { available: async () => true, confirm: async () => true },
      environment: hostEnv,
      initialize: false,
      beforeStandingRules: () => {},
      projectForUse: (task) =>
        task === "deploy-task" && project ? { id: project, name: "Website" } : undefined,
    });
    expect(await reopened.check(input, asker)).toMatchObject({ decision: "allow" });
    expect(backend.standingSuggested(entry.ref, entry.revision)).toBe(false);
    expect(await backend.setStandingSuggestion(entry.ref, entry.revision, true)).toBe(true);
    expect(backend.standingSuggested(entry.ref, entry.revision)).toBe(true);
    expect(await backend.setStandingSuggestion(entry.ref, entry.revision, false)).toBe(true);
    expect(await backend.check(input, asker)).toMatchObject({ decision: "allow" });
    expect(await backend.setStandingSuggestion(entry.ref, entry.revision, true)).toBe(true);
    const requests = new SecretRequests(backend);
    const resultInput = { ...input, result: { format: "json" as const, maxBytes: 4096 } };
    expect(await backend.check(resultInput, asker)).toMatchObject({ decision: "ask" });
    const resultReceipt = await requests.inject(
      { ...resultInput, id: "result-staging", reason: "Check staging result" },
      asker,
    );
    expect(resultReceipt.state).toBe("waiting");
    expect(requests.status(resultReceipt.request)).toMatchObject({ state: "waiting" });
    expect(await backend.standingCandidate(resultReceipt.request, entry.ref)).toBeUndefined();
    await requests.cancel(resultReceipt.request);
    const receipt = await requests.inject(
      { ...input, id: "deploy-staging", reason: "Check staging" },
      asker,
    );
    await expect.poll(() => requests.status(receipt.request)?.state).toBe("completed");
    expect(backend.history().find((item) => item.request === receipt.request)).toMatchObject({
      approval: "rule",
      standing: true,
    });
    let backup: RecoveryFiles | undefined;
    expect(
      await backend.backupRecovery(async (files) => {
        backup = { archive: Buffer.from(files.archive), key: Buffer.from(files.key) };
        return "saved";
      }),
    ).toBe("saved");
    if (!backup) throw new Error("No backup");
    const contents = openRecovery(backup.archive, backup.key);
    if (!contents) throw new Error("Backup could not be opened");
    const legacyHistory = secretHistorySchema.omit({ standing: true });
    expect(contents.history.some((item) => item.request === receipt.request)).toBe(true);
    expect(contents.history.every((item) => legacyHistory.safeParse(item).success)).toBe(true);
    clearRecovery(contents);
    backup.archive.fill(0);
    backup.key.fill(0);
    project = "project-other";
    expect(await backend.check(input, asker)).toMatchObject({ decision: "ask" });
    project = "project-website";
    const replacement = await backend.putSecret(
      entry.ref,
      entry.label,
      Buffer.from("invented-replacement-token"),
      {
        discoverable: true,
      },
    );
    if (!replacement) throw new Error("Replacement was not saved");
    expect(backend.standingSuggested(replacement.ref, replacement.revision)).toBe(false);
    expect(await backend.check(input, asker)).toMatchObject({ decision: "ask" });
  });
});
