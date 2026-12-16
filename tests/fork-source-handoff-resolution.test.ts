import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it, vi } from "vitest";
import {
  cleanGitEnv,
  commit,
  createFixture,
  createPullMergeRef,
  git,
  recordCandidateCheck,
  SELECTED_TAG,
} from "./helpers/forkStableSync";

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

// Each test drives the CLI through local Git and API processes. The slowest fastest run measured
// 6.9 s on an Intel Mac, so the budget is five times that, rounded up (docs/test-cohorts.md).
vi.setConfig({ testTimeout: 35_000 });

type Fixture = Awaited<ReturnType<typeof createFixture>>;

const handoff = { GITHUB_EVENT_NAME: "workflow_dispatch", FORK_SOURCE_HANDOFF_TAG: SELECTED_TAG };
const RESOLVED = "fork stable edit\nupstream stable 0.8.18\n";

/**
 * Fork stable edits `src/upstream.txt`, which the selected tag edits too, so Git cannot merge
 * them alone. Answers a clone to build resolutions in and the new stable tip.
 */
function conflictingStable(fixture: Fixture) {
  const work = join(fixture.root, "resolution-work");
  execFileSync("git", ["clone", "--quiet", fixture.forkBare, work], { env: cleanGitEnv() });
  git(work, "checkout", "--quiet", "-b", "stable-conflict", "origin/stable");
  const stableSha = commit(
    work,
    "feat: the fork edits the upstream file too",
    "src/upstream.txt",
    "fork stable edit\n",
  );
  git(work, "push", "origin", `${stableSha}:refs/heads/stable`);
  git(work, "fetch", "--quiet", "origin", "--tags");
  return { work, stableSha };
}

/**
 * A person's resolution of that merge, committed with the parents and message given and pushed
 * to a branch of its own, as the fork keeps it.
 */
function resolution(
  work: string,
  parents: readonly [string, string],
  message: { tag: string; tagSha: string; baseSha: string },
): string {
  git(work, "checkout", "--quiet", "--detach", parents[0]);
  commit(work, "chore: stage the resolved file", "src/upstream.txt", RESOLVED);
  const tree = git(work, "rev-parse", "HEAD^{tree}");
  const sha = git(
    work,
    "commit-tree",
    tree,
    "-p",
    parents[0],
    "-p",
    parents[1],
    "-m",
    `chore(fork-sync): merge upstream ${message.tag}`,
    "-m",
    `Upstream stable tag: ${message.tag}\nUpstream tag commit: ${message.tagSha}\nFork stable base: ${message.baseSha}`,
  );
  git(work, "push", "--quiet", "origin", `${sha}:refs/heads/inf/resolution-${sha.slice(0, 12)}`);
  return sha;
}

// INFI-170: upstream v0.8.19 conflicts with fork stable in hundreds of files, so the source
// handoff takes one reviewed resolution, pinned on main, as the candidate of that exact merge.
describe("a pinned resolution of a conflicted source handoff", () => {
  it("refuses a conflicted merge with no pinned resolution, before any write", async () => {
    const fixture = await createFixture();
    const { stableSha } = conflictingStable(fixture);
    const result = await fixture.runWithEnv(
      { ...handoff, GITHUB_RUN_ID: "1400", FORK_STABLE_SYNC_EXPECTED_BASE: stableSha },
      "--publish",
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`Merge conflict while combining ${SELECTED_TAG}`);
    expect(fixture.api.requests.every((request) => request.method === "GET")).toBe(true);
    expect(
      git(fixture.forkBare, "for-each-ref", "--format=%(refname)", "refs/heads/fork-stable-sync/"),
    ).toBe("");
  });

  it("publishes the pinned resolution as the candidate and merges it as an eligible handoff", async () => {
    const fixture = await createFixture();
    const { work, stableSha } = conflictingStable(fixture);
    const pinned = resolution(work, [stableSha, fixture.tagSha], {
      tag: SELECTED_TAG,
      tagSha: fixture.tagSha,
      baseSha: stableSha,
    });
    const pin = { ...handoff, FORK_SOURCE_HANDOFF_RESOLUTION: pinned };

    const published = await fixture.runWithEnv(
      {
        ...pin,
        GITHUB_RUN_ID: "1401",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SERVER_URL: "https://github.com",
        FORK_STABLE_SYNC_EXPECTED_BASE: stableSha,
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
      validation_run_id: 1401,
      validation_attempt: 1,
    };
    expect(output).toMatchObject({
      outcome: "candidate-pull-request",
      candidate_sha: pinned,
      base_sha: stableSha,
      tag: SELECTED_TAG,
    });
    expect(git(fixture.forkBare, "rev-parse", `refs/heads/${output.branch}`)).toBe(pinned);
    expect(git(fixture.forkBare, "show", `${pinned}:src/upstream.txt`)).toBe(RESOLVED.trim());

    const pull = fixture.api.pulls.find((item) => item.number === output.pull_number);
    if (!pull) throw new Error("The fixture did not record the candidate pull request.");
    createPullMergeRef(fixture, pull);
    const dispatched = await fixture.runWithEnv(
      { ...pin, GITHUB_RUN_ID: "1401", GITHUB_RUN_ATTEMPT: "1" },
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
      pin,
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      stableSha,
    );
    expect(merged.status, merged.stderr).toBe(0);
    const result = JSON.parse(merged.stdout.trim()) as Record<string, unknown>;
    expect(sourceHandoffValidator(result)).toBe(true);
    expect(result).toMatchObject({
      outcome: "merged",
      source_handoff_eligible: true,
      landed_stable_sha: pinned,
      base_sha: stableSha,
      tag: SELECTED_TAG,
      tag_sha: fixture.tagSha,
      tag_ancestry_verified: true,
    });
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(pinned);
    expect(git(fixture.forkBare, "show", "-s", "--format=%P", pinned)).toBe(
      `${stableSha} ${fixture.tagSha}`,
    );
  });

  it("refuses a pinned resolution that does not record this exact merge, before any write", async () => {
    const fixture = await createFixture();
    const { work, stableSha } = conflictingStable(fixture);
    const wrong = {
      "an earlier stable base": resolution(work, [fixture.baseSha, fixture.tagSha], {
        tag: SELECTED_TAG,
        tagSha: fixture.tagSha,
        baseSha: fixture.baseSha,
      }),
      "reversed parents": resolution(work, [fixture.tagSha, stableSha], {
        tag: SELECTED_TAG,
        tagSha: fixture.tagSha,
        baseSha: stableSha,
      }),
      "another tag in its message": resolution(work, [stableSha, fixture.tagSha], {
        tag: "v0.8.17",
        tagSha: fixture.tagSha,
        baseSha: stableSha,
      }),
      "one parent only": git(
        work,
        "commit-tree",
        git(work, "rev-parse", `${stableSha}^{tree}`),
        "-p",
        stableSha,
        "-m",
        `chore(fork-sync): merge upstream ${SELECTED_TAG}`,
        "-m",
        `Upstream stable tag: ${SELECTED_TAG}\nUpstream tag commit: ${fixture.tagSha}\nFork stable base: ${stableSha}`,
      ),
    };
    git(work, "push", "--quiet", "origin", `${wrong["one parent only"]}:refs/heads/inf/one-parent`);
    for (const [why, sha] of Object.entries(wrong)) {
      const result = await fixture.runWithEnv(
        {
          ...handoff,
          FORK_SOURCE_HANDOFF_RESOLUTION: sha,
          GITHUB_RUN_ID: "1402",
          FORK_STABLE_SYNC_EXPECTED_BASE: stableSha,
        },
        "--publish",
      );
      expect(result.status, why).not.toBe(0);
      expect(result.stderr, why).toContain(`Pinned resolution ${sha}`);
    }
    const missing = "f".repeat(40);
    const unknown = await fixture.runWithEnv(
      {
        ...handoff,
        FORK_SOURCE_HANDOFF_RESOLUTION: missing,
        GITHUB_RUN_ID: "1403",
        FORK_STABLE_SYNC_EXPECTED_BASE: stableSha,
      },
      "--publish",
    );
    expect(unknown.status).not.toBe(0);
    expect(unknown.stderr).toContain(`Pinned resolution ${missing} could not be fetched`);
    expect(fixture.api.requests.every((request) => request.method === "GET")).toBe(true);
    expect(
      git(fixture.forkBare, "for-each-ref", "--format=%(refname)", "refs/heads/fork-stable-sync/"),
    ).toBe("");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(stableSha);
  });

  it("builds its own candidate for a merge Git makes alone, whatever resolution is pinned", async () => {
    const fixture = await createFixture();
    const result = await fixture.runWithEnv(
      {
        ...handoff,
        FORK_SOURCE_HANDOFF_RESOLUTION: "e".repeat(40),
        FORK_STABLE_SYNC_EXPECTED_BASE: fixture.baseSha,
      },
      "--dry-run",
    );
    expect(result.status, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout.trim()) as { candidate_sha: string };
    expect(output.candidate_sha).not.toBe("e".repeat(40));
    expect(git(fixture.forkWork, "show", "-s", "--format=%P", output.candidate_sha)).toBe(
      `${fixture.baseSha} ${fixture.tagSha}`,
    );
  });
});
