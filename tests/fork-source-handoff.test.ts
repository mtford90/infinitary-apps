import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it, vi } from "vitest";
import {
  createFixture,
  createPullMergeRef,
  git,
  publish,
  recordCandidateCheck,
  SELECTED_TAG,
} from "./helpers/forkStableSync";
import { loadYamlFile, workflowString } from "./helpers/releaseWorkflows";

const sourceHandoffValidator = new Ajv2020({
  strict: true,
  strictTuples: false,
  validateFormats: false,
}).compile(
  JSON.parse(
    readFileSync(
      new URL("../scripts/fork-stable-sync-output.schema.json", import.meta.url),
      "utf8",
    ),
  ),
);

// These tests drive the CLI through local Git and API processes; the default five seconds can expire during that work.
vi.setConfig({ testTimeout: 15_000 });

// INFI-160: one manual source handoff from main, with FORK_STABLE_SYNC_PUBLISH left off, publishes and
// merges only the pinned upstream tag at the exact stable base its dispatch names.
describe("the manual source handoff", () => {
  const handoff = { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_SOURCE_HANDOFF_TAG: SELECTED_TAG };

  it("publishes, checks and merges the pinned tag by hand while publication stays off", async () => {
    const fixture = await createFixture();
    const published = await fixture.runWithEnv(
      {
        ...handoff,
        GITHUB_RUN_ID: "1300",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SERVER_URL: "https://github.com",
        FORK_STABLE_SYNC_EXPECTED_BASE: fixture.baseSha,
      },
      "--publish-general",
    );
    expect(published.status, published.stderr).toBe(0);
    const output = {
      ...(JSON.parse(published.stdout.trim()) as {
        outcome: string;
        pull_number: number;
        candidate_sha: string;
        base_sha: string;
        branch: string;
        candidate_check_id: number;
      }),
      validation_run_id: 1300,
      validation_attempt: 1,
    };
    expect(output).toMatchObject({
      outcome: "candidate-pull-request",
      base_sha: fixture.baseSha,
      tag: SELECTED_TAG,
    });
    const pull = fixture.api.pulls.find((item) => item.number === output.pull_number);
    if (!pull) throw new Error("The fixture did not record the candidate pull request.");
    createPullMergeRef(fixture, pull);
    const dispatched = await fixture.runWithEnv(
      { ...handoff, GITHUB_RUN_ID: "1300", GITHUB_RUN_ATTEMPT: "1" },
      "--dispatch-candidate-checks",
      String(output.pull_number),
      output.candidate_sha,
      output.base_sha,
      output.branch,
    );
    expect(dispatched.status, dispatched.stderr).toBe(0);
    const recorded = await recordCandidateCheck(
      fixture,
      output,
      JSON.parse(dispatched.stdout.trim()) as {
        ci_run_id: number;
        journeys_run_id: number;
        ci_run_key: string;
        journeys_run_key: string;
      },
    );
    expect(recorded.status, recorded.stderr).toBe(0);

    const merged = await fixture.runWithEnv(
      handoff,
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(merged.status, merged.stderr).toBe(0);
    const result = JSON.parse(merged.stdout.trim()) as Record<string, unknown>;
    expect(sourceHandoffValidator(result)).toBe(true);
    expect(result).toMatchObject({
      outcome: "merged",
      source_handoff_eligible: true,
      landed_stable_sha: output.candidate_sha,
      base_sha: fixture.baseSha,
      tag: SELECTED_TAG,
      tag_sha: fixture.tagSha,
    });
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(output.candidate_sha);
  }, 30_000);

  it.each(["--dry-run", "--publish"])(
    "refuses %s once a newer eligible release exists, before any write",
    async (mode) => {
      const fixture = await createFixture();
      fixture.releases.unshift({
        tag_name: "v0.8.99",
        draft: false,
        prerelease: false,
        published_at: "2026-12-14T00:00:00Z",
      });
      const result = await fixture.runWithEnv(
        { ...handoff, GITHUB_RUN_ID: "1301", FORK_STABLE_SYNC_EXPECTED_BASE: fixture.baseSha },
        mode,
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(
        `Upstream v0.8.99 is not the pinned source-handoff tag ${SELECTED_TAG}`,
      );
      expect(fixture.api.requests.every((request) => request.method === "GET")).toBe(true);
      expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    },
  );

  it("refuses a stable base other than the pinned one, before any write", async () => {
    const fixture = await createFixture();
    const result = await fixture.runWithEnv(
      { ...handoff, GITHUB_RUN_ID: "1302", FORK_STABLE_SYNC_EXPECTED_BASE: fixture.baselineSha },
      "--publish",
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      `Fork stable is at ${fixture.baseSha}, not the pinned base ${fixture.baselineSha}`,
    );
    expect(fixture.api.requests.every((request) => request.method === "GET")).toBe(true);
    expect(
      git(fixture.forkBare, "for-each-ref", "--format=%(refname)", "refs/heads/fork-stable-sync/"),
    ).toBe("");
  });

  it("keeps scheduled runs and dispatches missing the pinned tag or base unpublished", async () => {
    const fixture = await createFixture();
    for (const [overrides, message] of [
      [
        {
          ...handoff,
          GITHUB_EVENT_NAME: "schedule",
          FORK_STABLE_SYNC_EXPECTED_BASE: fixture.baseSha,
        },
        "disabled until FORK_STABLE_SYNC_PUBLISH is true",
      ],
      [
        { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_EXPECTED_BASE: fixture.baseSha },
        "has no pinned bare vX.Y.Z upstream tag",
      ],
      [handoff, "needs the exact stable base SHA"],
    ] as const) {
      const result = await fixture.runWithEnv({ ...overrides, GITHUB_RUN_ID: "1303" }, "--publish");
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(message);
    }
    expect(fixture.api.requests).toHaveLength(0);
  });

  it("refuses to merge a candidate for any tag but the pinned one", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    const merge = await fixture.runWithEnv(
      { ...handoff, FORK_SOURCE_HANDOFF_TAG: "v0.8.99" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain(
      `Upstream ${SELECTED_TAG} is not the pinned source-handoff tag v0.8.99`,
    );
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });
});

// The source handoff consumes the merge producer's exact stdout, never a rebuilt copy of it.
it("keeps the merge producer's exact stdout as an artifact and exits as the producer did", () => {
  type Step = {
    name?: string;
    run?: string;
    if?: string;
    uses?: string;
    with?: Record<string, string>;
  };
  const workflow = loadYamlFile(".github/workflows/fork-stable-sync.yml") as {
    jobs: { merge?: { steps?: Step[] } };
  };
  const steps = workflow.jobs.merge?.steps ?? [];
  const producer = steps.find((step) => step.run?.includes("--merge-candidate"));
  const keeper = steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
  if (!producer?.run || !keeper?.with)
    throw new Error("The merge job lost its producer or artifact step.");

  const root = mkdtempSync(join(tmpdir(), "fork-merge-stdout-"));
  try {
    const bin = join(root, "bin");
    const runnerTemp = join(root, "runner-temp");
    mkdirSync(bin);
    mkdirSync(runnerTemp);
    const producerStdout =
      '{"outcome":"write-outcome-unknown","source_handoff_eligible":false,"stable_ref":"refs/heads/stable"}\n';
    writeFileSync(join(root, "stdout.json"), producerStdout);
    writeFileSync(join(bin, "node"), `#!/bin/sh\ncat "${join(root, "stdout.json")}"\nexit 1\n`);
    chmodSync(join(bin, "node"), 0o755);
    const step = spawnSync("bash", ["-e", "-c", producer.run], {
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        RUNNER_TEMP: runnerTemp,
        PULL_NUMBER: "41",
        EXPECTED_HEAD_SHA: "a".repeat(40),
        EXPECTED_BASE_SHA: "b".repeat(40),
      },
      encoding: "utf8",
    });
    expect(step.status).toBe(1);
    expect(step.stdout).toBe(producerStdout);
    const kept = workflowString(keeper.with.path ?? "", { runner: { temp: runnerTemp } });
    expect(readFileSync(kept, "utf8")).toBe(producerStdout);
    expect(keeper.if).toBe("always()");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The fork's squash exception belongs only to the sync App, for the reviewed resolution.
it("rejects a stale head before minting the fork-only Git credential on the guarded job", () => {
  type Step = {
    run?: string;
    id?: string;
    uses?: string;
    env?: Record<string, string>;
    with?: Record<string, string>;
  };
  const { env, jobs } = loadYamlFile(".github/workflows/fork-stable-sync.yml") as {
    env: Record<string, string>;
    jobs: Record<string, { environment?: string; steps: Step[] }>;
  };
  expect(Object.keys(jobs).filter((key) => jobs[key]?.environment === "fork-stable-sync")).toEqual([
    "merge",
  ]);
  const [guard, mint, checkout] = jobs.merge?.steps ?? [];
  const run = guard?.run;
  const headInput = guard?.env?.EXPECTED_HEAD_SHA;
  const pin = env.FORK_SOURCE_HANDOFF_RESOLUTION;
  if (!run || !headInput || !pin || !mint?.id || !checkout?.with?.token)
    throw new Error("Missing the pin guard, App token or authenticated checkout.");
  const check = (head: string) =>
    spawnSync("bash", ["-e", "-c", run], {
      env: {
        ...env,
        EXPECTED_HEAD_SHA: workflowString(headInput, {
          inputs: { expected_head_sha: head },
        }),
      },
    }).status;
  expect(check("384e12a17658689086eb93a5db6f2c3025e5e7c5")).toBe(1);
  expect(check(pin)).toBe(0);
  expect(mint.uses).toMatch(/^actions\/create-github-app-token@[0-9a-f]{40}$/);
  expect(mint.with).toEqual({
    "app-id": "6261177",
    "private-key": "${{ secrets.FORK_SYNC_APP_PRIVATE_KEY }}",
    repositories: "infinitary-apps",
    "permission-contents": "write",
    "permission-workflows": "write",
  });
  expect(checkout.uses).toMatch(/^actions\/checkout@/);
  expect(
    workflowString(checkout.with.token, {
      steps: { [mint.id]: { outputs: { token: "installation" } } },
      github: { token: "built-in" },
    }),
  ).toBe("installation");
});
