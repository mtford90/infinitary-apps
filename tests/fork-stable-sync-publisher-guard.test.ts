import { describe, expect, it } from "vitest";
import {
  createFixture,
  createPullMergeRef,
  dispatchCandidateChecks,
  FORK,
  git,
  PUBLISH_JOB_NAME,
  PUBLISH_RUN_TITLE,
  publish,
  recordCandidateCheck,
} from "./helpers/forkStableSync";

describe("the fork stable-sync publisher guard", () => {
  it("orders a rerun of an older publisher run after a later-created passing run", async () => {
    const fixture = await createFixture();
    const firstAttempt = await publish(fixture, "1200", "1");
    createPullMergeRef(fixture, firstAttempt.pull);
    const firstRuns = await dispatchCandidateChecks(fixture, firstAttempt.output);
    const firstResult = await recordCandidateCheck(fixture, firstAttempt.output, firstRuns);
    expect(firstResult.status, firstResult.stderr).toBe(0);

    const laterCreated = await publish(fixture, "1201", "1");
    expect(laterCreated.output.candidate_sha).toBe(firstAttempt.output.candidate_sha);
    const laterRuns = await dispatchCandidateChecks(fixture, laterCreated.output);
    const laterResult = await recordCandidateCheck(fixture, laterCreated.output, laterRuns);
    expect(laterResult.status, laterResult.stderr).toBe(0);
    expect(laterCreated.pull.body).toContain("publish-run=1201 publish-attempt=1");
    expect(fixture.api.checkRuns[firstAttempt.output.candidate_sha]).toHaveLength(2);

    fixture.api.failCandidateMarkerPatch = true;
    const failedRerun = await fixture.runWithEnv(
      {
        GITHUB_EVENT_NAME: "schedule",
        GITHUB_RUN_ID: "1200",
        GITHUB_RUN_ATTEMPT: "2",
        FORK_STABLE_SYNC_PUBLISH: "true",
      },
      "--publish-general",
    );
    expect(failedRerun.status).not.toBe(0);
    expect(failedRerun.stderr).toContain(
      `GitHub REST write PATCH /repos/${FORK}/pulls/${laterCreated.pull.number}: returned HTTP 500.`,
    );
    expect(laterCreated.pull.body).toContain("publish-run=1201 publish-attempt=1");
    const rerun = fixture.api.publisherRuns.find((run) => run.id === 1200);
    if (!rerun) throw new Error("The fixture did not record the rerun of publisher run 1200.");
    rerun.run_started_at = "2026-12-10T14:00:00Z";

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
  }, 15_000);

  it.each(["missing", "tied"] as const)(
    "refuses publisher history with %s attempt start times",
    async (order) => {
      const fixture = await createFixture();
      const { output, pull } = await publish(fixture);
      createPullMergeRef(fixture, pull);
      const firstRun = fixture.api.publisherRuns.find((run) => run.id === output.validation_run_id);
      if (!firstRun?.run_started_at) {
        throw new Error("The fixture did not record the publisher run start time.");
      }
      const ambiguousRun = {
        ...firstRun,
        id: 1201,
        created_at: "2026-12-10T14:00:00Z",
      };
      if (order === "missing") delete ambiguousRun.run_started_at;
      fixture.api.publisherRuns.push(ambiguousRun);
      fixture.api.publisherJobs["1201:1"] = [
        {
          id: 12010,
          name: PUBLISH_JOB_NAME,
          status: "completed",
          conclusion: "success",
          steps: [],
        },
      ];

      const merge = await fixture.runWithEnv(
        { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
        "--merge-candidate",
        String(pull.number),
        output.candidate_sha,
        fixture.baseSha,
      );
      expect(merge.status).not.toBe(0);
      expect(merge.stderr).toContain(
        order === "missing" ? "without a usable start time" : "ambiguous start order",
      );
      expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    },
    15_000,
  );

  it("ignores a completed skipped publisher run even when its start time is missing", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    fixture.api.publisherRuns.push({
      id: 1300,
      run_attempt: 1,
      path: ".github/workflows/fork-stable-sync.yml@refs/heads/main",
      event: "schedule",
      head_sha: git(fixture.forkWork, "rev-parse", "HEAD"),
      head_branch: "main",
      display_title: PUBLISH_RUN_TITLE,
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-10T14:00:00Z",
      html_url: `https://github.com/${FORK}/actions/runs/1300`,
    });
    fixture.api.publisherJobs["1300:1"] = [
      {
        id: 13000,
        name: PUBLISH_JOB_NAME,
        status: "completed",
        conclusion: "skipped",
        steps: [],
      },
    ];

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status, merge.stderr).toBe(0);
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(output.candidate_sha);
  }, 15_000);

  it("rechecks the candidate after the final publisher-history lookup", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    let publisherJobReads = 0;
    fixture.api.afterPublisherJobsRead = () => {
      publisherJobReads += 1;
      if (publisherJobReads === 2) pull.state = "closed";
    };

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain("not an open draft owned by the stable-tag sync bot");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  }, 15_000);

  it.each(["ci", "journeys"] as const)(
    "refuses a %s rerun that starts during publisher-history validation",
    async (workflow) => {
      const fixture = await createFixture();
      const { output, pull } = await publish(fixture);
      createPullMergeRef(fixture, pull);
      const runs = await dispatchCandidateChecks(fixture, output);
      const recorded = await recordCandidateCheck(fixture, output, runs);
      expect(recorded.status, recorded.stderr).toBe(0);
      const runId = workflow === "ci" ? runs.ci_run_id : runs.journeys_run_id;
      const run = fixture.api.workflowRuns[output.candidate_sha]?.find(
        (candidate) => candidate.id === runId,
      );
      if (!run) throw new Error(`The fixture did not record the ${workflow} run.`);
      let publisherJobReads = 0;
      fixture.api.afterPublisherJobsRead = () => {
        publisherJobReads += 1;
        if (publisherJobReads !== 2) return;
        run.run_attempt = 2;
        run.status = "in_progress";
        run.conclusion = null;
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
        `The pinned .github/workflows/${workflow}.yml workflow run did not pass on the exact candidate head and branch.`,
      );
      expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    },
    15_000,
  );

  it("refuses workflow history at GitHub's 1,000-result cap", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const runs = await dispatchCandidateChecks(fixture, output);
    const recorded = await recordCandidateCheck(fixture, output, runs);
    expect(recorded.status, recorded.stderr).toBe(0);
    const candidateRun = fixture.api.publisherRuns.find(
      (run) => run.id === output.validation_run_id,
    );
    if (!candidateRun) throw new Error("The fixture did not record the candidate publisher run.");
    const fillers = Array.from({ length: 999 }, (_, index) => ({
      ...candidateRun,
      id: 3000 + index,
      run_started_at: "2026-12-10T11:00:00Z",
      created_at: "2026-12-10T11:00:00Z",
      html_url: `https://github.com/${FORK}/actions/runs/${3000 + index}`,
    }));
    fixture.api.publisherRuns.push(...fillers, {
      ...candidateRun,
      id: 1,
      run_attempt: 2,
      run_started_at: "2026-12-10T14:00:00Z",
      created_at: "2026-12-10T10:00:00Z",
      html_url: `https://github.com/${FORK}/actions/runs/1`,
    });

    const merge = await fixture.runWithEnv(
      { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(merge.status).not.toBe(0);
    expect(merge.stderr).toContain("reached GitHub's 1,000-result search limit");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    const historyReads = fixture.api.requests.filter(
      ({ method, path }) =>
        method === "GET" &&
        path.startsWith(`/repos/${FORK}/actions/workflows/fork-stable-sync.yml/runs?`),
    );
    expect(historyReads).toHaveLength(10);
    expect(historyReads.at(-1)?.path).toContain("page=10");
  }, 15_000);
});
