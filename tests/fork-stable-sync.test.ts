import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it, vi } from "vitest";
import {
  assertStableBaseUnmoved,
  assertTagPinUnchanged,
  assertTagUnmoved,
  compareStableVersions,
  findStableBaseline,
  parseStableVersion,
  selectStableRelease,
  selectStableReleases,
  validateSyncAncestry,
} from "../scripts/fork-stable-sync.mjs";
import {
  BASE_TAG,
  buildJob,
  CANDIDATE_CHECK,
  CI_WORKFLOW_PATH,
  cleanGitEnv,
  commit,
  createFixture,
  createPullMergeRef,
  dispatchCandidateChecks,
  FORK,
  git,
  gitPushFault,
  moveCandidateHead,
  PUBLISH_JOB_NAME,
  PUBLISH_RUN_TITLE,
  passingChecks,
  publish,
  recordCandidateCheck,
  recordCandidateDispatchFailure,
  SELECTED_TAG,
} from "./helpers/forkStableSync";
import { jobStarts, loadYamlFile, workflowString } from "./helpers/releaseWorkflows";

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

describe("the requested fork stable-tag sync", () => {
  it("selects the highest published bare stable tag by numeric version", () => {
    const releases = [
      { tag_name: "v0.9.9", draft: false, prerelease: false, published_at: "2026-01-01T00:00:00Z" },
      {
        tag_name: "v0.10.0",
        draft: false,
        prerelease: false,
        published_at: "2026-02-01T00:00:00Z",
      },
      {
        tag_name: "v9.0.0-rc.1",
        draft: false,
        prerelease: true,
        published_at: "2026-03-01T00:00:00Z",
      },
      { tag_name: "v10.0.0", draft: true, prerelease: false, published_at: null },
      { tag_name: "v0.11.0", draft: false, prerelease: false, published_at: null },
      {
        tag_name: "v2.4.1-7-g1234567",
        draft: false,
        prerelease: false,
        published_at: "2026-04-01T00:00:00Z",
      },
    ];
    expect(selectStableRelease(releases)).toBe(releases[1]);
    expect(selectStableReleases(releases).map((release) => release.tag_name)).toEqual([
      "v0.10.0",
      "v0.9.9",
    ]);
  });

  it("accepts only canonical bare versions and compares numeric components", () => {
    expect(parseStableVersion("v0.8.17")).toEqual([0n, 8n, 17n]);
    expect(parseStableVersion("v01.8.17")).toBeNull();
    expect(parseStableVersion("v0.8.17-alpha.1")).toBeNull();
    expect(parseStableVersion("v0.8.17-4-gabcd")).toBeNull();
    expect(parseStableVersion(undefined)).toBeNull();
    expect(compareStableVersions("v0.10.0", "v0.9.99")).toBeGreaterThan(0);
    expect(compareStableVersions("v100000000000000000000.0.0", "v9.9.9")).toBeGreaterThan(0);
  });

  it("refuses moved refs, stale stable tips, broken ancestry, and version regressions", () => {
    const baseSha = "a".repeat(40);
    const tagSha = "b".repeat(40);
    expect(() => assertTagUnmoved(tagSha, "c".repeat(40))).toThrow(/moved/);
    expect(() => assertStableBaseUnmoved(baseSha, "c".repeat(40))).toThrow(/moved/);
    expect(() =>
      assertTagPinUnchanged("v0.8.18", "b".repeat(40), [
        { tag: "v0.8.18", tagSha: "a".repeat(40), baseSha: "c".repeat(40), source: "PR #14" },
      ]),
    ).toThrow(/moved.*PR #14/);
    expect(
      validateSyncAncestry({
        baseTag: "v0.9.0",
        selectedTag: "v0.10.0",
        baseInStable: true,
        baseInSelected: true,
        selectedInStable: false,
      }),
    ).toBe("candidate");
    expect(
      validateSyncAncestry({
        baseTag: "v0.9.0",
        selectedTag: "v0.10.0",
        baseInStable: true,
        baseInSelected: true,
        selectedInStable: true,
      }),
    ).toBe("already-integrated");
    expect(() =>
      validateSyncAncestry({
        baseTag: "v0.9.0",
        selectedTag: "v0.8.9",
        baseInStable: true,
        baseInSelected: false,
        selectedInStable: false,
      }),
    ).toThrow(/regresses/);
    expect(() =>
      validateSyncAncestry({
        baseTag: "v0.9.0",
        selectedTag: "v0.10.0",
        baseInStable: false,
        baseInSelected: true,
        selectedInStable: false,
      }),
    ).toThrow(/ancestry/);
  });

  it("finds the highest upstream bare-tag baseline by ancestry, not the published-release list", async () => {
    const fixture = await createFixture();
    const baseline = await findStableBaseline(
      [SELECTED_TAG, BASE_TAG, "v0.8.19-rc.1"],
      fixture.baseSha,
      async (tag) => (tag === SELECTED_TAG ? fixture.tagSha : fixture.baselineSha),
      async (ancestor, descendant) =>
        spawnSync(
          "git",
          ["-C", fixture.forkWork, "merge-base", "--is-ancestor", ancestor, descendant],
          { env: cleanGitEnv() },
        ).status === 0,
    );
    expect(baseline).toEqual({ tag: BASE_TAG, tagSha: fixture.baselineSha });
  });

  it("refuses a published release below an unpublished stable tag already in fork stable", async () => {
    const fixture = await createFixture();
    const unpublishedTag = "v0.8.19";
    const unpublishedSha = commit(
      fixture.upstreamWork,
      "feat: advance upstream stable without publishing a release",
      "src/upstream.txt",
      "upstream stable 0.8.19\n",
    );
    git(fixture.upstreamWork, "tag", unpublishedTag, unpublishedSha);
    git(fixture.upstreamWork, "push", "upstream", "main", "--tags");
    git(
      fixture.forkWork,
      "fetch",
      fixture.upstreamBare,
      `refs/tags/${unpublishedTag}:refs/tags/${unpublishedTag}`,
    );
    git(
      fixture.forkWork,
      "checkout",
      "--quiet",
      "-b",
      "stable-with-unpublished-tag",
      fixture.baseSha,
    );
    git(fixture.forkWork, "merge", "--no-ff", "--no-edit", unpublishedSha);
    const integratedSha = git(fixture.forkWork, "rev-parse", "HEAD");
    git(fixture.forkWork, "push", "origin", `${integratedSha}:refs/heads/stable`);
    fixture.api.branchSha = integratedSha;

    const result = await fixture.run("--dry-run");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      `Selected ${SELECTED_TAG} regresses behind fork stable ${unpublishedTag}`,
    );
    expect(fixture.releases.map((release) => release.tag_name)).not.toContain(unpublishedTag);
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(integratedSha);
    expect(fixture.api.requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("builds a dry-run candidate with independent stable and upstream changes and no remote writes", async () => {
    const fixture = await createFixture();
    const result = await fixture.run("--dry-run");
    expect(result.status, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout.trim()) as Record<string, string | boolean>;
    expect(output).toMatchObject({
      outcome: "dry-run",
      published: false,
      base_sha: fixture.baseSha,
      base_tag: BASE_TAG,
      tag: SELECTED_TAG,
      tag_sha: fixture.tagSha,
    });
    const candidate = String(output.candidate_sha);
    expect(git(fixture.forkWork, "show", "-s", "--format=%P", candidate)).toBe(
      `${fixture.baseSha} ${fixture.tagSha}`,
    );
    expect(git(fixture.forkWork, "show", `${candidate}:src/fork-stable.txt`)).toBe(
      "fork stable change",
    );
    expect(git(fixture.forkWork, "show", `${candidate}:src/upstream.txt`)).toBe(
      "upstream stable 0.8.18",
    );
    expect(git(fixture.forkWork, "show", "-s", "--format=%B", candidate)).toContain(
      `Upstream tag commit: ${fixture.tagSha}`,
    );
    expect(
      git(fixture.forkBare, "for-each-ref", "--format=%(refname)", "refs/heads/fork-stable-sync/"),
    ).toBe("");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    expect(fixture.api.requests.every((request) => request.method === "GET")).toBe(true);

    const readsBeforeRejectedMode = fixture.api.requests.length;
    const refused = await fixture.runWithEnv({}, "--publish");
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("publication is disabled");
    expect(fixture.api.requests).toHaveLength(readsBeforeRejectedMode);
  });

  it("pins the peeled commit of an annotated selected stable tag", async () => {
    const fixture = await createFixture();
    git(fixture.upstreamWork, "tag", "-d", SELECTED_TAG);
    git(
      fixture.upstreamWork,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "tag",
      "-a",
      SELECTED_TAG,
      fixture.tagSha,
      "-m",
      "Published upstream stable tag",
    );
    git(fixture.upstreamWork, "push", "--force", "upstream", `refs/tags/${SELECTED_TAG}`);
    const tagObjectSha = git(fixture.upstreamWork, "rev-parse", `refs/tags/${SELECTED_TAG}`);
    expect(git(fixture.upstreamWork, "rev-parse", `refs/tags/${SELECTED_TAG}^{commit}`)).toBe(
      fixture.tagSha,
    );
    expect(tagObjectSha).not.toBe(fixture.tagSha);

    const result = await fixture.run("--dry-run");
    expect(result.status, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout.trim()) as Record<string, string | boolean>;
    expect(output.tag_sha).toBe(fixture.tagSha);
    expect(git(fixture.forkWork, "show", "-s", "--format=%P", String(output.candidate_sha))).toBe(
      `${fixture.baseSha} ${fixture.tagSha}`,
    );
  });

  it("refuses off-fork, off-main, and mismatched event-revision runs before reading GitHub", async () => {
    const fixture = await createFixture();
    for (const overrides of [
      { GITHUB_REPOSITORY: "someone-else/infinitary-apps" },
      { GITHUB_REF: "refs/heads/stable" },
      { GITHUB_SHA: "f".repeat(40) },
    ]) {
      const result = await fixture.runWithEnv(overrides, "--dry-run");
      expect(result.status).not.toBe(0);
      expect(fixture.api.requests).toHaveLength(0);
    }
  });

  it("refuses a stable move during candidate PR creation before reporting success", async () => {
    const fixture = await createFixture();
    const movedWork = join(fixture.root, "concurrent-stable");
    execFileSync("git", ["clone", "--quiet", fixture.forkBare, movedWork], { env: cleanGitEnv() });
    git(movedWork, "checkout", "--quiet", "-b", "stable-concurrent", "origin/stable");
    const concurrentSha = commit(
      movedWork,
      "chore: move stable during candidate publication",
      "src/concurrent.txt",
      "concurrent\n",
    );
    let stableReads = 0;
    const moveAfterPublishGuardRead = (sha: string) => {
      stableReads += 1;
      if (stableReads < 3) {
        fixture.api.afterBranchRead = moveAfterPublishGuardRead;
        return;
      }
      expect(sha).toBe(fixture.baseSha);
      git(movedWork, "push", "origin", `${concurrentSha}:refs/heads/stable`);
      fixture.api.branchSha = concurrentSha;
    };
    fixture.api.afterBranchRead = moveAfterPublishGuardRead;

    const result = await fixture.runWithEnv(
      {
        GITHUB_EVENT_NAME: "schedule",
        GITHUB_RUN_ID: "1201",
        GITHUB_RUN_ATTEMPT: "1",
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--publish",
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Fork stable moved during candidate preparation");
    expect(result.stdout).not.toContain("candidate-pull-request");
    expect(fixture.api.pulls).toHaveLength(1);
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(concurrentSha);
  });

  it("refuses a stable move observed after an already-integrated candidate before reporting a skip", async () => {
    const fixture = await createFixture();
    const integratedWork = join(fixture.root, "integrated-work");
    execFileSync("git", ["clone", "--quiet", fixture.forkBare, integratedWork], {
      env: cleanGitEnv(),
    });
    git(integratedWork, "checkout", "--quiet", "-b", "integrated-stable", "origin/stable");
    git(integratedWork, "merge", "--no-commit", "--no-ff", fixture.tagSha);
    git(
      integratedWork,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-m",
      "Merge the published stable tag in the fixture",
      "-m",
      `Upstream stable tag: ${SELECTED_TAG}\nUpstream tag commit: ${fixture.tagSha}\nFork stable base: ${fixture.baseSha}`,
    );
    const integratedSha = git(integratedWork, "rev-parse", "HEAD");
    git(integratedWork, "push", "origin", `${integratedSha}:refs/heads/stable`);
    fixture.api.branchSha = integratedSha;
    const movedSha = commit(
      integratedWork,
      "chore: move stable after the skip read",
      "src/skip-race.txt",
      "later\n",
    );
    fixture.api.branchReads = [integratedSha, movedSha];

    const result = await fixture.run("--dry-run");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Fork stable moved during candidate preparation");
    expect(result.stdout).not.toContain("already-integrated");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(integratedSha);
  });

  it("publishes only a bot-owned draft candidate PR and does not advance stable", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    expect(output.base_sha).toBe(fixture.baseSha);
    expect(pull).toMatchObject({
      user: { login: "github-actions[bot]" },
      head: { repo: { full_name: FORK }, sha: output.candidate_sha },
      base: { ref: "stable", sha: fixture.baseSha },
      state: "open",
      draft: true,
      merged: false,
    });
    expect(pull.body).toContain(`tag-sha=${fixture.tagSha}`);
    expect(pull.body).toContain(`base-sha=${fixture.baseSha}`);
    expect(pull.body).toContain(`candidate-sha=${output.candidate_sha}`);
    expect(pull.body).toContain("publish-run=1200 publish-attempt=1");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    expect(git(fixture.forkBare, "rev-parse", `refs/heads/${pull.head.ref}`)).toBe(
      output.candidate_sha,
    );
    expect(
      fixture.api.requests
        .filter((request) => request.method !== "GET")
        .map((request) => request.path),
    ).toEqual([`/repos/${FORK}/pulls`, `/repos/${FORK}/check-runs`]);
    expect(fixture.api.checkRuns[output.candidate_sha]?.[0]).toMatchObject({
      id: output.candidate_check_id,
      name: CANDIDATE_CHECK,
      status: "in_progress",
      head_sha: output.candidate_sha,
    });
    expect(fixture.api.requests.some((request) => request.path.includes("/workflows/"))).toBe(
      false,
    );
  });

  it("validates the published candidate and records a PR-visible result on its exact head", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const verified = await fixture.runWithEnv(
      {
        GITHUB_EVENT_NAME: "schedule",
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--validate-candidate",
      String(pull.number),
      output.candidate_sha,
    );
    expect(verified.status, verified.stderr).toBe(0);
    expect(JSON.parse(verified.stdout.trim())).toMatchObject({
      outcome: "candidate-valid",
      candidate_sha: output.candidate_sha,
      base_sha: fixture.baseSha,
      tag_sha: fixture.tagSha,
    });

    const baselines = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, baselines);
    expect(recorded.status, recorded.stderr).toBe(0);
    const result = fixture.api.checkRuns[output.candidate_sha]?.at(-1);
    const runPrefix = `fork-stable-sync-${pull.number}-${output.candidate_sha.slice(0, 12)}-1200-1`;
    expect(result).toMatchObject({
      id: output.candidate_check_id,
      name: CANDIDATE_CHECK,
      head_sha: output.candidate_sha,
      status: "completed",
      conclusion: "success",
      app: { slug: "github-actions" },
      external_id: JSON.stringify({
        version: 1,
        publisher: { run_id: 1200, attempt: 1, check_run_id: output.candidate_check_id },
        candidate: {
          pull_number: pull.number,
          head_sha: output.candidate_sha,
          base_sha: fixture.baseSha,
          branch: output.branch,
        },
        ci: { id: 9001, attempt: 1, key: `${runPrefix}-ci` },
        journeys: { id: 9002, attempt: 1, key: `${runPrefix}-journeys` },
      }),
    });
    expect(result?.output?.summary).toContain(
      "Candidate CI: [run 9001](https://github.com/mtford90/infinitary-apps/actions/runs/9001)",
    );
    expect(result?.output?.summary).toContain(
      "Selected journeys: [run 9002](https://github.com/mtford90/infinitary-apps/actions/runs/9002)",
    );
    const writes = fixture.api.requests.filter(
      (request) =>
        request.method !== "GET" ||
        request.path === `/repos/${FORK}/check-runs/${output.candidate_check_id}`,
    );
    expect(writes.map((request) => [request.method, request.path])).toEqual([
      ["POST", `/repos/${FORK}/pulls`],
      ["POST", `/repos/${FORK}/check-runs`],
      ["POST", `/repos/${FORK}/actions/workflows/ci.yml/dispatches`],
      ["POST", `/repos/${FORK}/actions/workflows/journeys.yml/dispatches`],
      ["GET", `/repos/${FORK}/check-runs/${output.candidate_check_id}`],
      ["PATCH", `/repos/${FORK}/check-runs/${output.candidate_check_id}`],
    ]);
    expect(writes[2]?.body).toEqual({
      ref: output.branch,
      inputs: { candidate_run: `${runPrefix}-ci` },
      return_run_details: true,
    });
    expect(writes[3]?.body).toEqual({
      ref: output.branch,
      inputs: {
        candidate_run: `${runPrefix}-journeys`,
        files:
          "tests/e2e/secret-ask.spec.ts tests/e2e/secret-project.spec.ts tests/e2e/secrets-signed-removals.spec.ts",
        platforms: "both",
        base: output.base_sha,
      },
      return_run_details: true,
    });
  });

  it("records a failed newer PR check when a required workflow dispatch fails", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const firstRuns = await dispatchCandidateChecks(fixture, output);
    const firstResult = await recordCandidateCheck(fixture, output, firstRuns);
    expect(firstResult.status, firstResult.stderr).toBe(0);
    expect(fixture.api.checkRuns[output.candidate_sha]?.at(-1)?.conclusion).toBe("success");

    const secondAttempt = await publish(fixture, "1241");
    fixture.api.failedWorkflowDispatches.add("journeys");
    const failedDispatch = await fixture.runWithEnv(
      {
        GITHUB_EVENT_NAME: "schedule",
        GITHUB_RUN_ID: "1241",
        GITHUB_RUN_ATTEMPT: "1",
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--dispatch-candidate-checks",
      String(secondAttempt.output.pull_number),
      secondAttempt.output.candidate_sha,
      secondAttempt.output.base_sha,
      secondAttempt.output.branch,
    );
    expect(failedDispatch.status).not.toBe(0);

    const recordedFailure = await recordCandidateDispatchFailure(
      fixture,
      secondAttempt.output,
      "1241",
    );
    expect(recordedFailure.status, recordedFailure.stderr).toBe(0);
    const checks = fixture.api.checkRuns[output.candidate_sha] ?? [];
    expect(checks).toHaveLength(2);
    expect(checks[0]?.conclusion).toBe("success");
    expect(checks.at(-1)).toMatchObject({
      name: CANDIDATE_CHECK,
      head_sha: output.candidate_sha,
      conclusion: "failure",
      output: { title: "Candidate checks were not dispatched" },
    });
    expect(Date.parse(checks[1]?.started_at ?? "")).toBeGreaterThan(
      Date.parse(checks[0]?.started_at ?? ""),
    );

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain("candidate-validation check");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  }, 15_000);

  it("keeps an earlier pass non-authorizing while the newest candidate attempt has no result", async () => {
    const fixture = await createFixture();
    const firstAttempt = await publish(fixture);
    createPullMergeRef(fixture, firstAttempt.pull);
    const runs = await dispatchCandidateChecks(fixture, firstAttempt.output);
    const firstResult = await recordCandidateCheck(fixture, firstAttempt.output, runs);
    expect(firstResult.status, firstResult.stderr).toBe(0);

    const newerAttempt = await publish(fixture, "1241");
    const checks = fixture.api.checkRuns[firstAttempt.output.candidate_sha] ?? [];
    expect(checks).toHaveLength(2);
    expect(checks[0]).toMatchObject({ status: "completed", conclusion: "success" });
    expect(checks[1]).toMatchObject({
      id: newerAttempt.output.candidate_check_id,
      status: "in_progress",
    });
    const [previousCheck, pendingCheck] = checks;
    if (!previousCheck || !pendingCheck) {
      throw new Error("The fixture did not create two candidate check attempts.");
    }
    pendingCheck.started_at = previousCheck.started_at;
    expect(pendingCheck.started_at).toBe(previousCheck.started_at);

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(firstAttempt.pull.number),
      firstAttempt.output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain(
      "exact candidate head does not have a completed passing candidate-validation check",
    );
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });

  it("rejects an older pass when a newer publish fails before creating its check", async () => {
    const fixture = await createFixture();
    const firstAttempt = await publish(fixture);
    createPullMergeRef(fixture, firstAttempt.pull);
    const runs = await dispatchCandidateChecks(fixture, firstAttempt.output);
    const firstResult = await recordCandidateCheck(fixture, firstAttempt.output, runs);
    expect(firstResult.status, firstResult.stderr).toBe(0);
    expect(fixture.api.checkRuns[firstAttempt.output.candidate_sha]?.at(-1)).toMatchObject({
      status: "completed",
      conclusion: "success",
    });

    fixture.api.failCandidateCheckPost = true;
    const failedPublish = await fixture.runWithEnv(
      {
        GITHUB_EVENT_NAME: "schedule",
        GITHUB_RUN_ID: "1241",
        GITHUB_RUN_ATTEMPT: "1",
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--publish",
    );
    expect(failedPublish.status).not.toBe(0);
    expect(failedPublish.stderr).toContain("fixture candidate check POST failure");
    expect(fixture.api.checkRuns[firstAttempt.output.candidate_sha]).toHaveLength(1);
    expect(firstAttempt.pull.body).toContain("publish-run=1241 publish-attempt=1");

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(firstAttempt.pull.number),
      firstAttempt.output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain("latest candidate publish job did not complete successfully");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });

  it("rejects an older pass when a newer publish cannot update its PR marker", async () => {
    const fixture = await createFixture();
    const firstAttempt = await publish(fixture);
    createPullMergeRef(fixture, firstAttempt.pull);
    const runs = await dispatchCandidateChecks(fixture, firstAttempt.output);
    const recorded = await recordCandidateCheck(fixture, firstAttempt.output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    expect(fixture.api.checkRuns[firstAttempt.output.candidate_sha]).toHaveLength(1);

    fixture.api.failCandidateMarkerPatch = true;
    const failedPublish = await fixture.runWithEnv(
      {
        GITHUB_EVENT_NAME: "schedule",
        GITHUB_RUN_ID: "1241",
        GITHUB_RUN_ATTEMPT: "1",
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--publish",
    );
    expect(failedPublish.status).not.toBe(0);
    expect(failedPublish.stderr).toContain("fixture candidate marker PATCH failure");
    expect(firstAttempt.pull.body).toContain("publish-run=1200 publish-attempt=1");
    expect(fixture.api.checkRuns[firstAttempt.output.candidate_sha]).toHaveLength(1);

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(firstAttempt.pull.number),
      firstAttempt.output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain("does not identify GitHub's latest publish run and attempt");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });

  it("rechecks candidate checks against the refreshed publisher marker", async () => {
    const fixture = await createFixture();
    const attempt = await publish(fixture);
    createPullMergeRef(fixture, attempt.pull);
    const runs = await dispatchCandidateChecks(fixture, attempt.output);
    const recorded = await recordCandidateCheck(fixture, attempt.output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    let pullReads = 0;
    fixture.api.afterPullRead = (pull) => {
      pullReads += 1;
      if (pullReads === 2) {
        pull.body = pull.body.replace(
          "publish-run=1200 publish-attempt=1",
          "publish-run=1201 publish-attempt=1",
        );
      }
    };

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(attempt.pull.number),
      attempt.output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain("does not match the latest candidate publish attempt");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });

  it("compares publisher identity with the final pull request reread", async () => {
    const fixture = await createFixture();
    const attempt = await publish(fixture);
    createPullMergeRef(fixture, attempt.pull);
    const runs = await dispatchCandidateChecks(fixture, attempt.output);
    const recorded = await recordCandidateCheck(fixture, attempt.output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    let pullReads = 0;
    fixture.api.afterPullRead = (pull) => {
      pullReads += 1;
      if (pullReads !== 3) return;
      pull.body = pull.body.replace(
        "publish-run=1200 publish-attempt=1",
        "publish-run=1201 publish-attempt=1",
      );
      fixture.api.publisherRuns.push({
        id: 1201,
        run_attempt: 1,
        path: ".github/workflows/fork-stable-sync.yml@refs/heads/main",
        event: "schedule",
        head_sha: git(fixture.forkWork, "rev-parse", "HEAD"),
        head_branch: "main",
        display_title: PUBLISH_RUN_TITLE,
        status: "completed",
        conclusion: "success",
        run_started_at: "2026-12-10T13:00:00Z",
        created_at: "2026-12-10T13:00:00Z",
        html_url: `https://github.com/${FORK}/actions/runs/1201`,
      });
      fixture.api.publisherJobs["1201:1"] = [
        {
          id: 12010,
          name: PUBLISH_JOB_NAME,
          status: "completed",
          conclusion: "success",
          steps: [],
        },
      ];
    };

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(attempt.pull.number),
      attempt.output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain(
      "Candidate provenance changed while its final check result was being revalidated",
    );
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  }, 15_000);

  it("refuses a pull-request merge ref whose tree differs from the tested candidate", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    const mergeSha = createPullMergeRef(fixture, pull);
    const mergeWork = join(fixture.root, `pull-${pull.number}-merge`);
    writeFileSync(join(mergeWork, "src/upstream.txt"), "changed merge tree\n");
    git(mergeWork, "add", "src/upstream.txt");
    const wrongTree = git(mergeWork, "write-tree");
    const wrongMergeSha = git(
      mergeWork,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit-tree",
      wrongTree,
      "-p",
      fixture.baseSha,
      "-p",
      output.candidate_sha,
      "-m",
      "candidate merge ref with a changed tree",
    );
    expect(git(mergeWork, "show", "-s", "--format=%P", wrongMergeSha)).toBe(
      `${fixture.baseSha} ${output.candidate_sha}`,
    );
    expect(git(mergeWork, "rev-parse", `${wrongMergeSha}^{tree}`)).not.toBe(
      git(mergeWork, "rev-parse", `${output.candidate_sha}^{tree}`),
    );
    git(mergeWork, "push", "--force", "origin", `${wrongMergeSha}:refs/pull/${pull.number}/merge`);
    const requestsBeforeValidation = fixture.api.requests.length;

    const result = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "schedule", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--validate-candidate",
      String(pull.number),
      output.candidate_sha,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("exact tested stable/tag tree");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    expect(
      fixture.api.requests
        .slice(requestsBeforeValidation)
        .every((request) => request.method === "GET"),
    ).toBe(true);
    expect(mergeSha).not.toBe(wrongMergeSha);
  });

  it("records a failed candidate result when the stable base moves during the selected checks", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const baselines = await dispatchCandidateChecks(fixture, output);
    const movedWork = join(fixture.root, "moved-stable");
    execFileSync("git", ["clone", "--quiet", fixture.forkBare, movedWork], { env: cleanGitEnv() });
    git(movedWork, "checkout", "--quiet", "-b", "stable-move", "origin/stable");
    const movedSha = commit(
      movedWork,
      "chore: advance stable during checks",
      "src/stable-moved.txt",
      "moved\n",
    );
    git(movedWork, "push", "origin", `${movedSha}:refs/heads/stable`);
    fixture.api.branchSha = movedSha;
    fixture.api.branchReads = [movedSha];
    const recorded = await recordCandidateCheck(fixture, output, baselines);
    expect(recorded.status, recorded.stderr).toBe(0);
    expect(fixture.api.checkRuns[output.candidate_sha]?.at(-1)).toMatchObject({
      conclusion: "failure",
    });
    expect(fixture.api.checkRuns[output.candidate_sha]?.at(-1)?.output?.summary).toContain(
      "Fork stable moved",
    );
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(movedSha);
  });

  it("merges only after exact candidate checks and emits the pinned source-handoff contract", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const baselines = await dispatchCandidateChecks(fixture, output);
    const candidateResult = await recordCandidateCheck(fixture, output, baselines);
    expect(candidateResult.status, candidateResult.stderr).toBe(0);

    const result = await fixture.runWithEnv(
      { FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(result.status, result.stderr).toBe(0);
    const handoff = JSON.parse(result.stdout.trim()) as Record<string, unknown>;
    expect(sourceHandoffValidator(handoff)).toBe(true);
    expect(sourceHandoffValidator({ ...handoff, source_handoff_eligible: false })).toBe(false);
    expect(sourceHandoffValidator({ ...handoff, tag_ancestry_verified: false })).toBe(false);
    expect(sourceHandoffValidator({ ...handoff, unexpected_authority: true })).toBe(false);
    expect(sourceHandoffValidator({ ...handoff, promotion_pointer_update_permitted: true })).toBe(
      false,
    );
    expect(handoff).toMatchObject({
      outcome: "merged",
      write_outcome: "confirmed-updated",
      stable_update_performed: true,
      source_handoff_eligible: true,
      stable_ref: "refs/heads/stable",
      pull_number: pull.number,
      landed_stable_sha: output.candidate_sha,
      base_sha: fixture.baseSha,
      tag: SELECTED_TAG,
      tag_sha: fixture.tagSha,
      tag_ref_matches: true,
      tag_ancestry_verified: true,
    });
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(output.candidate_sha);
    expect(git(fixture.forkBare, "show", "-s", "--format=%P", output.candidate_sha)).toBe(
      `${fixture.baseSha} ${fixture.tagSha}`,
    );
    expect(git(fixture.forkBare, "show", "-s", "--format=%B", output.candidate_sha)).toContain(
      `Upstream tag commit: ${fixture.tagSha}`,
    );
  }, 15_000);

  // The captain's pick for the fork: "Prepare one manual handoff and one final hand install", with
  // FORK_STABLE_SYNC_PUBLISH left off and one pinned upstream tag at an exact stable base.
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
        "--publish",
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
          { ...handoff, GITHUB_EVENT_NAME: "schedule", FORK_STABLE_SYNC_EXPECTED_BASE: fixture.baseSha },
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

  it("rejects a dispatched CI run whose @ref path names a different branch", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const ciRun = (fixture.api.workflowRuns[output.candidate_sha] ?? []).find(
      (run) => run.id === runs.ci_run_id,
    );
    if (!ciRun) throw new Error("The fixture did not record the dispatched CI run.");
    ciRun.path = `${CI_WORKFLOW_PATH}@refs/heads/another-branch`;

    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    expect(fixture.api.checkRuns[output.candidate_sha]?.at(-1)).toMatchObject({
      conclusion: "failure",
    });
    expect(fixture.api.checkRuns[output.candidate_sha]?.at(-1)?.output?.summary).toContain(
      "does not identify the exact candidate head and ref",
    );
  });

  it("rechecks the workflow ref before a guarded merge", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    const ciRun = (fixture.api.workflowRuns[output.candidate_sha] ?? []).find(
      (run) => run.id === runs.ci_run_id,
    );
    if (!ciRun) throw new Error("The fixture did not record the dispatched CI run.");
    ciRun.path = `${CI_WORKFLOW_PATH}@refs/heads/another-branch`;

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain("pinned .github/workflows/ci.yml workflow run did not pass");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });

  it("refuses a newer failed candidate check that appears during the guarded merge", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    fixture.api.afterJobsRead = () => {
      const checks = fixture.api.checkRuns[output.candidate_sha] ?? [];
      const latest = checks.at(-1);
      if (latest) {
        checks.push({
          ...latest,
          status: "completed",
          conclusion: "failure",
          started_at: new Date(Date.parse(latest.started_at) + 1).toISOString(),
        });
      }
    };

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain(
      "exact candidate head does not have a completed passing candidate-validation check",
    );
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });

  it("records failure if a CI rerun starts between run and job reads", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const ciRun = (fixture.api.workflowRuns[output.candidate_sha] ?? []).find(
      (run) => run.id === runs.ci_run_id,
    );
    if (!ciRun) throw new Error("The fixture did not record the dispatched CI run.");
    fixture.api.workflowJobs[`${ciRun.id}:1`] = [buildJob(ciRun.id * 10, "skipped")];
    fixture.api.workflowJobs[`${ciRun.id}:2`] = [buildJob(ciRun.id * 10 + 1, "success")];
    fixture.api.afterWorkflowRunRead = (run) => {
      if (run.id !== ciRun.id) return;
      run.run_attempt = 2;
      run.status = "in_progress";
      run.conclusion = null;
      fixture.api.afterWorkflowRunRead = undefined;
    };

    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    expect(fixture.api.checkRuns[output.candidate_sha]?.at(-1)).toMatchObject({
      conclusion: "failure",
    });
    expect(
      fixture.api.requests.some(
        (request) =>
          request.path === `/repos/${FORK}/actions/runs/${ciRun.id}/attempts/1/jobs?per_page=100`,
      ),
    ).toBe(true);
    expect(
      fixture.api.requests.some(
        (request) => request.path === `/repos/${FORK}/actions/runs/${ciRun.id}/jobs?per_page=100`,
      ),
    ).toBe(false);
  });

  it("refuses merge if a CI rerun starts while the pinned build is read", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    const ciRun = (fixture.api.workflowRuns[output.candidate_sha] ?? []).find(
      (run) => run.id === runs.ci_run_id,
    );
    if (!ciRun) throw new Error("The fixture did not record the dispatched CI run.");
    fixture.api.workflowJobs[`${ciRun.id}:2`] = [buildJob(ciRun.id * 10 + 1, "success")];
    fixture.api.afterWorkflowRunRead = (run) => {
      if (run.id !== ciRun.id) return;
      run.run_attempt = 2;
      run.status = "in_progress";
      run.conclusion = null;
      fixture.api.afterWorkflowRunRead = undefined;
    };

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain("pinned .github/workflows/ci.yml workflow run did not pass");
    expect(
      fixture.api.requests.some(
        (request) =>
          request.path === `/repos/${FORK}/actions/runs/${ciRun.id}/attempts/1/jobs?per_page=100`,
      ),
    ).toBe(true);
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });

  it.each(["head-moved", "closed"] as const)(
    "rechecks the candidate pull request after its build when its state is %s",
    async (state) => {
      const fixture = await createFixture();
      const { output, pull } = await publish(fixture);
      createPullMergeRef(fixture, pull);
      const runs = await dispatchCandidateChecks(fixture, output);
      const recorded = await recordCandidateCheck(fixture, output, runs);
      expect(recorded.status, recorded.stderr).toBe(0);
      fixture.api.afterJobsRead = () => {
        if (state === "head-moved") moveCandidateHead(fixture, pull, output.candidate_sha);
        else pull.state = "closed";
      };

      const merge = await fixture.runWithEnv(
        { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
        "--merge-candidate",
        String(pull.number),
        output.candidate_sha,
        fixture.baseSha,
      );
      expect(merge.status).not.toBe(0);
      expect(merge.stderr).toContain(
        state === "head-moved"
          ? "Candidate pull request head changed after the requested run"
          : "not an open draft",
      );
      expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    },
  );

  it("keeps an ambiguous successful remote ref separate from a failed push response", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    const fault = gitPushFault(fixture, "after-success");

    const result = await fixture.runWithEnv(
      {
        ...fault.env,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(result.status).not.toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({
      outcome: "write-outcome-unknown",
      write_outcome: "unknown",
      stable_update_performed: null,
      stable_ref: "refs/heads/stable",
      observed_stable_sha: output.candidate_sha,
      landed_stable_sha: output.candidate_sha,
      tag: SELECTED_TAG,
      tag_sha: fixture.tagSha,
      tag_ref_matches: true,
      tag_ancestry_verified: true,
      source_handoff_eligible: false,
    });
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(output.candidate_sha);
    expect(readFileSync(fault.logPath, "utf8").trim().split("\n")).toHaveLength(1);
  }, 15_000);

  it("refuses a late tag move before writing stable", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    let branchReads = 0;
    const moveTagAfterFinalRead = () => {
      branchReads += 1;
      if (branchReads < 2) {
        fixture.api.afterBranchRead = moveTagAfterFinalRead;
        return;
      }
      const movedSha = commit(
        fixture.upstreamWork,
        "chore: move the selected tag at the stable write boundary",
        "src/tag-moved-at-write.txt",
        "moved before write\n",
      );
      git(fixture.upstreamWork, "tag", "-f", SELECTED_TAG, movedSha);
      git(fixture.upstreamWork, "push", "--force", "upstream", `refs/tags/${SELECTED_TAG}`);
    };
    fixture.api.afterBranchRead = moveTagAfterFinalRead;

    const result = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("upstream tag moved");
    expect(branchReads).toBe(2);
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });

  it("reports a post-write tag move without allowing the updater pointer to advance", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    const movedSha = commit(
      fixture.upstreamWork,
      "chore: move the selected tag after the stable write",
      "src/tag-moved-after-write.txt",
      "moved after write\n",
    );
    git(fixture.upstreamWork, "push", "upstream", "main");
    const fault = gitPushFault(fixture, "move-tag-after-success");

    const result = await fixture.runWithEnv(
      {
        ...fault.env,
        FORK_SYNC_TEST_UPSTREAM_BARE: fixture.upstreamBare,
        FORK_SYNC_TEST_TAG: SELECTED_TAG,
        FORK_SYNC_TEST_TAG_SHA: movedSha,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(result.status).not.toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({
      outcome: "landed-provenance-unverified",
      write_outcome: "confirmed-updated",
      stable_update_performed: true,
      stable_ref: "refs/heads/stable",
      observed_stable_sha: output.candidate_sha,
      landed_stable_sha: output.candidate_sha,
      tag: SELECTED_TAG,
      tag_sha: fixture.tagSha,
      tag_ref_matches: false,
      tag_ancestry_verified: true,
      source_handoff_eligible: false,
    });
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(output.candidate_sha);
    expect(git(fixture.upstreamBare, "rev-parse", `refs/tags/${SELECTED_TAG}`)).toBe(movedSha);
    expect(readFileSync(fault.logPath, "utf8").trim().split("\n")).toHaveLength(1);
  }, 15_000);

  it("keeps a workflow-file candidate unpublished when its scoped push is refused", async () => {
    const fixture = await createFixture();
    const workflowTagSha = commit(
      fixture.upstreamWork,
      "chore: update an upstream workflow",
      ".github/workflows/upstream-release.yml",
      "name: Upstream release\n",
    );
    git(fixture.upstreamWork, "tag", "-f", SELECTED_TAG, workflowTagSha);
    git(fixture.upstreamWork, "push", "upstream", "main");
    git(fixture.upstreamWork, "push", "--force", "upstream", `refs/tags/${SELECTED_TAG}`);
    expect(
      git(fixture.upstreamBare, "show", `${workflowTagSha}:.github/workflows/upstream-release.yml`),
    ).toBe("name: Upstream release");
    const fault = gitPushFault(fixture, "reject-workflow-file");

    const result = await fixture.runWithEnv(
      {
        ...fault.env,
        GITHUB_EVENT_NAME: "schedule",
        GITHUB_RUN_ID: "1200",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SERVER_URL: "https://github.com",
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--publish",
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("workflow file push requires Workflows permission");
    expect(fixture.api.pulls).toHaveLength(0);
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    expect(
      git(fixture.forkBare, "for-each-ref", "--format=%(refname)", "refs/heads/fork-stable-sync/"),
    ).toBe("");
    const attemptedPush = readFileSync(fault.logPath, "utf8").trim();
    expect(attemptedPush).toContain("refs/heads/fork-stable-sync/");
    expect(attemptedPush).not.toContain("refs/heads/stable");
    const candidateSha = /(?:^|\s)([0-9a-f]{40}):refs\/heads\/fork-stable-sync\//.exec(
      attemptedPush,
    )?.[1];
    if (!candidateSha) throw new Error("The refused candidate push did not name its exact commit.");
    expect(
      git(fixture.forkWork, "show", `${candidateSha}:.github/workflows/upstream-release.yml`),
    ).toBe("name: Upstream release");
  });

  it("does not advance stable when the guarded workflow-file write is refused", async () => {
    const fixture = await createFixture();
    const workflowTagSha = commit(
      fixture.upstreamWork,
      "chore: update an upstream workflow",
      ".github/workflows/upstream-release.yml",
      "name: Upstream release\n",
    );
    git(fixture.upstreamWork, "tag", "-f", SELECTED_TAG, workflowTagSha);
    git(fixture.upstreamWork, "push", "upstream", "main");
    git(fixture.upstreamWork, "push", "--force", "upstream", `refs/tags/${SELECTED_TAG}`);
    const { output, pull } = await publish(fixture);
    expect(
      git(
        fixture.forkBare,
        "show",
        `${output.candidate_sha}:.github/workflows/upstream-release.yml`,
      ),
    ).toBe("name: Upstream release");
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    const fault = gitPushFault(fixture, "reject-workflow-file");

    const result = await fixture.runWithEnv(
      {
        ...fault.env,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("workflow file push requires Workflows permission");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    const attemptedPush = readFileSync(fault.logPath, "utf8").trim();
    expect(attemptedPush).toContain("refs/heads/stable");
    expect(attemptedPush).not.toContain("refs/heads/fork-stable-sync/");
  }, 15_000);

  it("reports an already-landed candidate after an exact no-op ref push", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    const fault = gitPushFault(fixture, "land-before-attempt");
    const result = await fixture.runWithEnv(
      {
        ...fault.env,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({
      outcome: "already-landed",
      stable_update_performed: false,
      landed_stable_sha: output.candidate_sha,
      tag: SELECTED_TAG,
      tag_sha: fixture.tagSha,
      tag_ancestry_verified: true,
    });
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(output.candidate_sha);
  }, 15_000);

  it.each([
    ["wrong head SHA", "f".repeat(40), undefined],
    ["wrong stable base SHA", undefined, "e".repeat(40)],
  ])(
    "refuses a manual merge with %s without moving stable",
    async (_label, wrongHead, wrongBase) => {
      const fixture = await createFixture();
      const { output, pull } = await publish(fixture);
      createPullMergeRef(fixture, pull);
      const baselines = await dispatchCandidateChecks(fixture, output);
      const recorded = await recordCandidateCheck(fixture, output, baselines);
      expect(recorded.status, recorded.stderr).toBe(0);
      const result = await fixture.runWithEnv(
        { FORK_STABLE_SYNC_PUBLISH: "true" },
        "--merge-candidate",
        String(pull.number),
        wrongHead ?? output.candidate_sha,
        wrongBase ?? fixture.baseSha,
      );
      expect(result.status).not.toBe(0);
      expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    },
  );

  it("refuses a failed candidate-validation check without a stable write", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    fixture.api.checkRuns[output.candidate_sha] = passingChecks(output.candidate_sha, [
      CANDIDATE_CHECK,
    ]).map((check) => ({ ...check, conclusion: "failure" }));
    const result = await fixture.runWithEnv(
      { FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("candidate-validation check");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });

  it.each(["missing", "failed", "build-missing", "build-skipped"] as const)(
    "records a non-passing candidate check for a %s ci.yml run",
    async (state) => {
      const fixture = await createFixture();
      const { output, pull } = await publish(fixture);
      createPullMergeRef(fixture, pull);
      if (state === "failed") fixture.api.workflowConclusions.ci = "failure";
      if (state === "missing") fixture.api.suppressedWorkflowDispatches.add("ci");
      const baselines = await dispatchCandidateChecks(fixture, output);
      if (state === "build-missing" || state === "build-skipped") {
        const ciRun = (fixture.api.workflowRuns[String(output.candidate_sha)] ?? []).find((run) =>
          run.path.startsWith(`${CI_WORKFLOW_PATH}@`),
        );
        expect(ciRun).toBeDefined();
        if (ciRun) {
          fixture.api.workflowJobs[`${ciRun.id}:${ciRun.run_attempt}`] =
            state === "build-missing"
              ? []
              : [
                  {
                    id: ciRun.id * 10,
                    name: "Manual request · Build (Linux)",
                    status: "completed",
                    conclusion: "success",
                    steps: [{ name: "Build the app", status: "completed", conclusion: "skipped" }],
                  },
                ];
        }
      }
      const recorded = await fixture.runWithEnv(
        {
          GITHUB_EVENT_NAME: "schedule",
          GITHUB_RUN_ID: String(output.validation_run_id),
          GITHUB_RUN_ATTEMPT: String(output.validation_attempt),
          FORK_STABLE_SYNC_PUBLISH: "true",
          FORK_STABLE_SYNC_WAIT_TIMEOUT_MS: "0",
        },
        "--record-candidate-check",
        String(pull.number),
        output.candidate_sha,
        output.base_sha,
        output.branch,
        String(baselines.ci_run_id),
        String(baselines.journeys_run_id),
        baselines.ci_run_key,
        baselines.journeys_run_key,
        String(output.candidate_check_id),
      );
      expect(recorded.status, recorded.stderr).toBe(0);
      expect(fixture.api.checkRuns[output.candidate_sha]?.at(-1)).toMatchObject({
        conclusion: "failure",
      });
      const result = await fixture.runWithEnv(
        { FORK_STABLE_SYNC_PUBLISH: "true" },
        "--merge-candidate",
        String(pull.number),
        output.candidate_sha,
        fixture.baseSha,
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("candidate-validation check");
      expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    },
  );

  it("uses a stable-ref lease to refuse a concurrent move after checks", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const baselines = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, baselines);
    expect(recorded.status, recorded.stderr).toBe(0);
    const movedWork = join(fixture.root, "concurrent-stable");
    execFileSync("git", ["clone", "--quiet", fixture.forkBare, movedWork], { env: cleanGitEnv() });
    git(movedWork, "checkout", "--quiet", "-b", "stable-concurrent", "origin/stable");
    const concurrentSha = commit(
      movedWork,
      "chore: win the stable ref race",
      "src/concurrent.txt",
      "concurrent\n",
    );
    git(movedWork, "push", "origin", `${concurrentSha}:refs/heads/stable-concurrent`);
    const fault = gitPushFault(fixture, "move-stable-before-attempt");
    const result = await fixture.runWithEnv(
      {
        ...fault.env,
        FORK_SYNC_TEST_STABLE_SHA: concurrentSha,
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Fork stable moved before the guarded candidate update.");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(concurrentSha);
  }, 15_000);

  it("refuses a moved upstream tag when the candidate is checked", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    const movedTag = commit(
      fixture.upstreamWork,
      "chore: move published tag in the fixture",
      "src/tag-move.txt",
      "moved\n",
    );
    git(fixture.upstreamWork, "tag", "-f", SELECTED_TAG, movedTag);
    git(fixture.upstreamWork, "push", "--force", "upstream", `refs/tags/${SELECTED_TAG}`);
    const result = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "schedule", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--validate-candidate",
      String(pull.number),
      output.candidate_sha,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("moved");
  });

  it("rejects edited PR provenance that disagrees with the immutable candidate commit", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    pull.body = pull.body.replace(`tag-sha=${fixture.tagSha}`, `tag-sha=${"f".repeat(40)}`);
    const result = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "schedule", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--validate-candidate",
      String(pull.number),
      output.candidate_sha,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("incomplete or inconsistent candidate provenance");
  });

  it("rejects a candidate whose immutable parent order disagrees with its recorded stable and tag", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    const reverseWork = join(fixture.root, "reversed-candidate");
    execFileSync("git", ["clone", "--quiet", fixture.forkBare, reverseWork], {
      env: cleanGitEnv(),
    });
    git(reverseWork, "checkout", "--quiet", "-b", "reversed-candidate", fixture.tagSha);
    git(reverseWork, "merge", "--no-ff", "--no-commit", fixture.baseSha);
    git(
      reverseWork,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-m",
      `chore(fork-sync): merge upstream ${SELECTED_TAG}`,
      "-m",
      `Upstream stable tag: ${SELECTED_TAG}\nUpstream tag commit: ${fixture.tagSha}\nFork stable base: ${fixture.baseSha}`,
    );
    const reversedSha = git(reverseWork, "rev-parse", "HEAD");
    git(reverseWork, "push", "--force", "origin", `${reversedSha}:refs/heads/${pull.head.ref}`);
    pull.head.sha = reversedSha;
    pull.body = pull.body.replaceAll(String(output.candidate_sha), reversedSha);

    const result = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "schedule", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--validate-candidate",
      String(pull.number),
      reversedSha,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("exact stable and upstream tag parents");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });

  it("scopes the scheduled and manual jobs and limits candidate dispatches to the exact two check workflows", () => {
    type Workflow = {
      "run-name"?: string;
      on: Record<string, unknown>;
      jobs: Record<
        string,
        {
          if?: string;
          permissions?: Record<string, string>;
          needs?: string[];
          outputs?: Record<string, string>;
          steps?: Array<{
            name?: string;
            run?: string;
            if?: string;
            with?: Record<string, unknown>;
          }>;
        }
      >;
    };
    const workflow = loadYamlFile(".github/workflows/fork-stable-sync.yml") as Workflow;
    const repository = FORK;
    const mainEvent = {
      repository,
      ref: "refs/heads/main",
    };
    const candidateNeeds = {
      publish: { result: "success", outputs: { outcome: "candidate-pull-request" } },
    };
    const starts = (
      job: string,
      github: Record<string, unknown>,
      inputs: Record<string, unknown> = {},
      vars: Record<string, unknown> = {},
      needs: Record<string, unknown> = {},
      status = { success: true, failure: false, always: true, cancelled: false },
    ) => jobStarts(workflow.jobs[job]?.if ?? "", { github, inputs, vars, needs }, status);

    // The captain's pick for main: one manual source handoff, with no nightly run started here.
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    const runName = workflow["run-name"];
    if (typeof runName !== "string") throw new Error("The stable-sync workflow has no run name.");
    expect(workflowString(runName, { github: { event_name: "schedule" }, inputs: {} })).toBe(
      PUBLISH_RUN_TITLE,
    );
    expect(
      workflowString(runName, {
        github: { event_name: "workflow_dispatch" },
        inputs: { mode: "publish" },
      }),
    ).toBe(PUBLISH_RUN_TITLE);
    expect(
      workflowString(runName, {
        github: { event_name: "workflow_dispatch" },
        inputs: { mode: "merge" },
      }),
    ).toBe("Guarded stable-tag candidate merge");
    expect(
      workflowString(runName, {
        github: { event_name: "workflow_dispatch" },
        inputs: { mode: "preview" },
      }),
    ).toBe("Preview stable-tag candidate");
    const eventShaExpression = `\${{ github.sha }}`;
    expect(workflow.jobs.preview?.steps?.[0]?.with?.ref).toBe(eventShaExpression);
    expect(workflow.jobs.publish?.steps?.[0]?.with?.ref).toBe(eventShaExpression);
    expect(workflow.jobs.merge?.steps?.[0]?.with?.ref).toBe(eventShaExpression);
    expect(workflow.jobs.publish?.permissions).toEqual({
      actions: "write",
      checks: "write",
      contents: "write",
      "pull-requests": "write",
    });
    expect(workflow.jobs["candidate-result"]?.permissions).toEqual({
      actions: "read",
      checks: "write",
      contents: "read",
      "pull-requests": "read",
    });
    expect(workflow.jobs.merge?.permissions).toEqual({
      actions: "read",
      checks: "read",
      contents: "write",
      "pull-requests": "read",
    });
    expect(workflow.jobs["candidate-result"]?.needs).toEqual(["publish"]);
    expect(workflow.jobs.publish?.outputs?.candidate_check_id).toContain("candidate_check_id");

    const schedule = { ...mainEvent, event_name: "schedule" };
    const enabled = { FORK_STABLE_SYNC_PUBLISH: "true" };
    expect(starts("publish", schedule, {}, enabled)).toBe(true);
    expect(starts("publish", { ...schedule, repository: "other/repo" }, {}, enabled)).toBe(false);
    expect(starts("publish", { ...schedule, ref: "refs/heads/stable" }, {}, enabled)).toBe(false);
    expect(starts("publish", schedule, {}, {})).toBe(false);
    expect(starts("candidate-result", schedule, {}, enabled, candidateNeeds)).toBe(true);
    expect(
      starts(
        "candidate-result",
        { ...schedule, repository: "other/repo" },
        {},
        enabled,
        candidateNeeds,
      ),
    ).toBe(false);
    expect(
      starts(
        "candidate-result",
        { ...schedule, ref: "refs/heads/stable" },
        {},
        enabled,
        candidateNeeds,
      ),
    ).toBe(false);
    expect(starts("candidate-result", schedule, {}, {}, candidateNeeds)).toBe(true);
    expect(
      starts(
        "candidate-result",
        schedule,
        {},
        {},
        { publish: { result: "failure", outputs: { outcome: "candidate-pull-request" } } },
        { success: false, failure: true, always: true, cancelled: false },
      ),
    ).toBe(true);

    const manual = { ...mainEvent, event_name: "workflow_dispatch" };
    expect(starts("preview", manual, { mode: "preview" })).toBe(true);
    expect(starts("preview", { ...manual, repository: "other/repo" }, { mode: "preview" })).toBe(
      false,
    );
    expect(starts("preview", { ...manual, ref: "refs/heads/feature" }, { mode: "preview" })).toBe(
      false,
    );
    expect(starts("publish", manual, { mode: "preview" }, enabled)).toBe(false);
    expect(starts("publish", manual, { mode: "publish" }, enabled)).toBe(true);
    expect(starts("merge", manual, { mode: "merge" }, enabled)).toBe(true);
    expect(starts("merge", schedule, { mode: "merge" }, enabled)).toBe(false);
    expect(
      starts("merge", { ...manual, repository: "other/repo" }, { mode: "merge" }, enabled),
    ).toBe(false);
    expect(
      starts("merge", { ...manual, ref: "refs/heads/feature" }, { mode: "merge" }, enabled),
    ).toBe(false);
    expect(starts("merge", manual, { mode: "merge" }, {})).toBe(false);
    const handoffBase = "a".repeat(40);
    expect(starts("publish", manual, { mode: "publish", expected_base_sha: handoffBase })).toBe(true);
    expect(starts("publish", manual, { mode: "publish", expected_base_sha: "" })).toBe(false);
    expect(starts("publish", manual, { mode: "preview", expected_base_sha: handoffBase })).toBe(
      false,
    );
    expect(starts("merge", manual, { mode: "merge", expected_base_sha: handoffBase })).toBe(true);
    expect(starts("merge", manual, { mode: "merge", expected_base_sha: "" })).toBe(false);

    const publishScript = workflow.jobs.publish?.steps?.find((step) =>
      step.name?.includes("Create or reuse"),
    );
    expect(publishScript?.run).toContain("--publish");
    const dispatchScript = workflow.jobs.publish?.steps?.find((step) =>
      step.name?.includes("Dispatch only"),
    );
    expect(dispatchScript?.run).toContain("--dispatch-candidate-checks");
    expect(dispatchScript?.if).toContain("candidate-pull-request");
    expect(workflow.jobs["candidate-result"]?.steps?.at(-1)?.run).toContain(
      "--record-candidate-check",
    );
    expect(workflow.jobs["candidate-result"]?.steps?.at(-1)?.run).toContain(
      "--record-candidate-dispatch-failure",
    );
    expect(workflow.jobs["candidate-result"]?.steps?.at(-1)?.run).toContain("$CANDIDATE_CHECK_ID");

    for (const file of ["ci.yml", "journeys.yml"]) {
      const calledWorkflow = loadYamlFile(`.github/workflows/${file}`) as {
        "run-name"?: string;
        on: {
          workflow_dispatch?: { inputs?: Record<string, { required?: boolean; type?: string }> };
        };
      };
      expect(calledWorkflow["run-name"]).toContain("candidate_run");
      expect(calledWorkflow.on.workflow_dispatch?.inputs?.candidate_run).toMatchObject({
        required: false,
        type: "string",
      });
    }
    const ciWorkflow = loadYamlFile(".github/workflows/ci.yml") as {
      jobs: { build?: { steps?: Array<{ name?: string; run?: string }> } };
    };
    expect(ciWorkflow.jobs.build?.steps?.find((step) => step.name === "Build the app")?.run).toBe(
      "pnpm build",
    );
  });

  // The source handoff consumes the merge producer's exact stdout, never a rebuilt copy of it.
  it("keeps the merge producer's exact stdout as an artifact and exits as the producer did", () => {
    type Step = { name?: string; run?: string; if?: string; uses?: string; with?: Record<string, string> };
    const workflow = loadYamlFile(".github/workflows/fork-stable-sync.yml") as {
      jobs: { merge?: { steps?: Step[] } };
    };
    const steps = workflow.jobs.merge?.steps ?? [];
    const producer = steps.find((step) => step.run?.includes("--merge-candidate"));
    const keeper = steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
    if (!producer?.run || !keeper?.with) throw new Error("The merge job lost its producer or artifact step.");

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
});
