import { realpathSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { ProtectedSecrets } from "./protected";
import { SecretRequests } from "./requests";
import { saveStandingApproval } from "./standingApproval";

// INFI-7: a standing grant requires a fresh confirmation of one selected
// credential and scope, and saving it never launches the waiting command.
async function fixture(confirm: () => Promise<boolean>) {
  let project = "project-website";
  const backend = await ProtectedSecrets.open({
    dir: scratchDir("standing-approval-"),
    custody: disposableCustody(),
    initialize: true,
    environment: hostEnv,
    authentication: { available: async () => true, confirm },
    beforeStandingRules: () => {},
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
