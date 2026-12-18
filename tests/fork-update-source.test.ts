import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  buildJob,
  CI_WORKFLOW_PATH,
  cleanGitEnv,
  commit,
  createFixture,
  createPullMergeRef,
  FORK,
  git,
  JOURNEYS_WORKFLOW_PATH,
  publish,
  recordCandidateCheck,
  SELECTED_TAG,
} from "./helpers/forkStableSync";

const prepareScript = fileURLToPath(new URL("../scripts/prepare-fork-update.ts", import.meta.url));

it("prepares the saved stable-tag sync commit after disposable stable advances", async () => {
  // The approved fork update must prepare the guarded producer's exact output, never the later branch tip.
  const fixture = await createFixture();
  const { output, pull } = await publish(fixture);
  createPullMergeRef(fixture, pull);
  const head = output.candidate_sha;
  const runKey = `fork-stable-sync-${pull.number}-${head.slice(0, 12)}-${output.validation_run_id}-${output.validation_attempt}`;
  const runs = {
    ci_run_id: 9001,
    ci_run_key: `${runKey}-ci`,
    journeys_run_id: 9002,
    journeys_run_key: `${runKey}-journeys`,
  };
  // Stand in for the already completed hosted checks; the producer runs without any dispatch.
  fixture.api.workflowRuns[head] = [
    [runs.ci_run_id, runs.ci_run_key, CI_WORKFLOW_PATH] as const,
    [runs.journeys_run_id, runs.journeys_run_key, JOURNEYS_WORKFLOW_PATH] as const,
  ].map(([id, key, path]) => ({
    id,
    run_attempt: 1,
    path: `${path}@refs/heads/${output.branch}`,
    event: "workflow_dispatch",
    head_sha: head,
    head_branch: output.branch,
    display_title: `Fork stable candidate · ${key}`,
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-10T12:50:00Z",
    html_url: `https://github.com/${FORK}/actions/runs/${id}`,
  }));
  fixture.api.workflowJobs[`${runs.ci_run_id}:1`] = [buildJob(runs.ci_run_id * 10, "success")];
  const recorded = await recordCandidateCheck(fixture, output, runs);
  expect(recorded.status, recorded.stderr).toBe(0);
  const produced = await fixture.runWithEnv(
    { FORK_STABLE_SYNC_PUBLISH: "true", GIT_ALLOW_PROTOCOL: "file" },
    "--merge-candidate",
    String(pull.number),
    head,
    fixture.baseSha,
  );
  expect(produced.status, produced.stderr).toBe(0);
  expect(fixture.api.requests.filter(({ path }) => path.endsWith("/dispatches"))).toEqual([]);
  const landed = git(fixture.forkBare, "rev-parse", "refs/heads/stable");
  expect(landed).toBe(head);
  const handoffPath = join(fixture.root, "handoff.json");
  writeFileSync(handoffPath, produced.stdout);

  git(fixture.forkWork, "checkout", "--detach", landed);
  const later = commit(
    fixture.forkWork,
    "fix: make a later fork-only change",
    "src/after.txt",
    "later\n",
  );
  git(fixture.forkWork, "push", "origin", `${later}:refs/heads/stable`);
  expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(later);
  expect(later).not.toBe(landed);

  const scratch = join(fixture.root, "prepared");
  mkdirSync(scratch);
  const prepare = () =>
    spawnSync(process.execPath, [prepareScript, handoffPath, fixture.forkBare, scratch], {
      encoding: "utf8",
      env: cleanGitEnv(),
    });
  const prepared = prepare();
  expect(prepared.status, prepared.stderr).toBe(0);
  const { checkout, ...pins } = JSON.parse(prepared.stdout);
  expect(pins).toEqual({ source_sha: landed, tag: SELECTED_TAG, tag_sha: fixture.tagSha });
  expect(git(checkout, "rev-parse", "HEAD")).toBe(landed);
  expect(git(checkout, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
  expect(git(checkout, "ls-files", "src/after.txt")).toBe("");
  expect(git(checkout, "status", "--porcelain")).toBe("");
  const paths = readdirSync(scratch);

  const handoff = JSON.parse(produced.stdout);
  writeFileSync(handoffPath, JSON.stringify({ ...handoff, landed_stable_sha: later }));
  const wrongParents = prepare();
  expect(wrongParents.status).toBe(1);
  expect(wrongParents.stdout).toBe("");
  expect(wrongParents.stderr).toContain("does not have the recorded stable base and peeled tag");
  expect(readdirSync(scratch)).toEqual(paths);

  writeFileSync(handoffPath, JSON.stringify({ ...handoff, tag: "v0.8.19" }));
  const wrongTag = prepare();
  expect(wrongTag.status).toBe(1);
  expect(wrongTag.stdout).toBe("");
  expect(wrongTag.stderr).toContain("landed commit provenance does not match");
  expect(readdirSync(scratch)).toEqual(paths);

  writeFileSync(handoffPath, JSON.stringify({ ...handoff, source_handoff_eligible: false }));
  const ineligible = prepare();
  expect(ineligible.status).toBe(1);
  expect(ineligible.stdout).toBe("");
  expect(ineligible.stderr).toContain("Expected an eligible stable-tag sync handoff");
  expect(readdirSync(scratch)).toEqual(paths);
  console.info(JSON.stringify({ producer: handoff, later_stable: later, prepared: pins }));
}, 25_000);
