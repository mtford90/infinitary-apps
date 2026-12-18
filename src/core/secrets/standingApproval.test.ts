import { realpathSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { ProtectedSecrets } from "./protected";
import { SecretRequests } from "./requests";
import { saveStandingApproval } from "./standingApproval";

// INFI-7: a standing grant requires a fresh confirmation of one selected
// credential and scope, and saving it never launches the waiting command.
async function fixture(confirm: () => Promise<boolean>, beforeStandingRules = () => {}) {
  let project = "project-website";
  const backend = await ProtectedSecrets.open({
    dir: scratchDir("standing-approval-"),
    custody: disposableCustody(),
    initialize: true,
    environment: hostEnv,
    authentication: { available: async () => true, confirm },
    beforeStandingRules,
    projectForUse: (task) =>
      task === "deploy-task" ? { id: project, name: "Website" } : undefined,
  });
  await backend.putSecret(
    "staging-deploy",
    "Staging deploy token",
    Buffer.from("invented-staging-deploy-token"),
    { discoverable: true },
  );
  const requests = new SecretRequests(backend);
  const receipt = await requests.inject(
    {
      id: "standing-approval",
      reason: "Check staging",
      env: { STAGING_DEPLOY_TOKEN: "staging-deploy" },
      argv: ["/usr/bin/true"],
      cwd: realpathSync(scratchDir("standing-approval-project-")),
    },
    { task: "deploy-task" },
  );
  return {
    backend,
    requests,
    receipt,
    setProject: (id: string) => {
      project = id;
    },
  };
}

describe("confirmed standing approval", () => {
  it("saves one named rule without launching or replaying its waiting request", async () => {
    const f = await fixture(async () => true);
    expect(f.receipt.state).toBe("waiting");
    expect(
      await saveStandingApproval({
        owner: { protected: f.backend, requests: f.requests },
        request: f.receipt.request,
        ref: "staging-deploy",
        scope: "project",
        now: Date.now,
        reason: "Approve this credential for the project",
      }),
    ).toBe("saved");
    expect(f.backend.authority()?.rules).toMatchObject([
      { secret: "staging-deploy", scope: { kind: "project", project: "project-website" } },
    ]);
    expect(f.requests.status(f.receipt.request)?.state).toBe("invalidated");
  });

  it("saves nothing when native confirmation is refused", async () => {
    const f = await fixture(async () => false);
    expect(
      await saveStandingApproval({
        owner: { protected: f.backend, requests: f.requests },
        request: f.receipt.request,
        ref: "staging-deploy",
        scope: "all-projects",
        now: Date.now,
        reason: "Approve this credential in all projects",
      }),
    ).toBe("unconfirmed");
    expect(f.backend.authority()?.rules).toEqual([]);
    expect(f.requests.status(f.receipt.request)?.state).toBe("waiting");
    await f.requests.cancel(f.receipt.request);
  });

  it("rejects a proposal built from a snapshot before a standing rule was removed", async () => {
    const f = await fixture(async () => true);
    expect(
      await saveStandingApproval({
        owner: { protected: f.backend, requests: f.requests },
        request: f.receipt.request,
        ref: "staging-deploy",
        scope: "project",
        now: Date.now,
        reason: "Approve this credential",
      }),
    ).toBe("saved");
    const snapshot = f.backend.authority();
    if (!snapshot) throw new Error("No authority");
    let resume!: () => void;
    const waiting = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const staleProposal = (async () => {
      await waiting;
      return f.backend.proposeAuthority(
        { rules: snapshot.rules, devices: snapshot.devices },
        snapshot,
      );
    })();
    const removal = f.backend.proposeAuthority({ rules: [], devices: snapshot.devices }, snapshot);
    if (!removal) throw new Error("No removal proposal");
    const proof = await f.backend.confirmAuthority(
      removal.digest,
      Date.now() + 60000,
      "Remove the approval",
    );
    expect(await f.backend.saveAuthority(removal.authority, proof)).toBe("stored");
    resume();
    expect(await staleProposal).toBeUndefined();
    expect(f.backend.authority()?.rules).toEqual([]);
  });

  it("does not upgrade the format when a confirmed proposal is stale", async () => {
    let markers = 0;
    const f = await fixture(
      async () => true,
      () => {
        markers++;
      },
    );
    const candidate = await f.backend.standingCandidate(f.receipt.request, "staging-deploy");
    if (!candidate) throw new Error("No standing candidate");
    const standing = f.backend.proposeAuthority(
      {
        rules: [
          {
            id: "standing",
            effect: "allow",
            secret: "staging-deploy",
            scope: {
              kind: "project",
              project: candidate.project.id,
              revision: candidate.record.revision,
            },
          },
        ],
        devices: [],
      },
      f.backend.authority(),
    );
    if (!standing) throw new Error("No standing proposal");
    const proof = await f.backend.confirmAuthority(
      standing.digest,
      Date.now() + 60000,
      "Approve standing access",
    );
    const changed = f.backend.proposeAuthority(
      {
        rules: [{ id: "ask-all", effect: "ask", secret: "staging-deploy" }],
        devices: [],
      },
      f.backend.authority(),
    );
    if (!changed) throw new Error("No authority proposal");
    const other = await f.backend.confirmAuthority(
      changed.digest,
      Date.now() + 60000,
      "Keep asking",
    );
    expect(await f.backend.saveAuthority(changed.authority, other)).toBe("stored");
    expect(await f.backend.saveAuthority(standing.authority, proof)).toBe("invalid");
    expect(markers).toBe(0);
    await f.requests.cancel(f.receipt.request);
  });

  it("refuses a duplicate revision and scope without adding another rule", async () => {
    const f = await fixture(async () => true);
    const first = {
      owner: { protected: f.backend, requests: f.requests },
      request: f.receipt.request,
      ref: "staging-deploy",
      scope: "project" as const,
      now: Date.now,
      reason: "Approve this credential for the project",
    };
    expect(await saveStandingApproval(first)).toBe("saved");
    const proposal = f.backend.proposeAuthority(
      {
        rules: [
          ...(f.backend.authority()?.rules ?? []),
          { id: "ask-all", effect: "ask", secret: "staging-deploy" },
        ],
        devices: [],
      },
      f.backend.authority(),
    );
    if (!proposal) throw new Error("No authority proposal");
    const proof = await f.backend.confirmAuthority(
      proposal.digest,
      Date.now() + 60000,
      "Keep asking",
    );
    expect(await f.backend.saveAuthority(proposal.authority, proof)).toBe("stored");
    const second = await f.requests.inject(
      {
        id: "second",
        reason: "Check staging again",
        env: { STAGING_DEPLOY_TOKEN: "staging-deploy" },
        argv: ["/usr/bin/true"],
        cwd: realpathSync(scratchDir("standing-duplicate-project-")),
      },
      { task: "deploy-task" },
    );
    expect(second.state).toBe("waiting");
    expect(await saveStandingApproval({ ...first, request: second.request })).toBe("changed");
    expect(f.backend.authority()?.rules.filter((rule) => rule.scope)).toHaveLength(1);
    await f.requests.cancel(second.request);
  });

  it("refuses a request withdrawn at the staged authority commit boundary", async () => {
    const f = await fixture(async () => true);
    const candidate = f.backend.standingCandidate.bind(f.backend);
    let reads = 0;
    vi.spyOn(f.backend, "standingCandidate").mockImplementation(async (request, ref) => {
      reads++;
      if (reads === 4) await f.requests.cancel(request);
      return candidate(request, ref);
    });
    expect(
      await saveStandingApproval({
        owner: { protected: f.backend, requests: f.requests },
        request: f.receipt.request,
        ref: "staging-deploy",
        scope: "project",
        now: Date.now,
        reason: "Approve this credential for the project",
      }),
    ).toBe("unavailable");
    expect(reads).toBe(4);
    expect(f.backend.authority()?.rules).toEqual([]);
  });

  it("saves nothing if the project changes during confirmation", async () => {
    let change = () => {};
    const f = await fixture(async () => {
      change();
      return true;
    });
    change = () => f.setProject("project-other");
    expect(
      await saveStandingApproval({
        owner: { protected: f.backend, requests: f.requests },
        request: f.receipt.request,
        ref: "staging-deploy",
        scope: "project",
        now: Date.now,
        reason: "Approve this credential for the project",
      }),
    ).toBe("changed");
    expect(f.backend.authority()?.rules).toEqual([]);
    await f.requests.cancel(f.receipt.request);
  });
});
