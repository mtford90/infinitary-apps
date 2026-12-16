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
  FORK,
  git,
  recordCandidateCheck,
  SELECTED_TAG,
} from "./helpers/forkStableSync";
import { loadYamlFile } from "./helpers/releaseWorkflows";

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
  resolved = RESOLVED,
): string {
  git(work, "checkout", "--quiet", "--detach", parents[0]);
  commit(work, "chore: stage the resolved file", "src/upstream.txt", resolved);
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

  // INFI-175 keeps the original bot draft intact while validating a corrected resolution.
  it("publishes a corrected resolution beside the original draft and merges only the checked head", async () => {
    const fixture = await createFixture();
    const { work, stableSha } = conflictingStable(fixture);
    const parents = [stableSha, fixture.tagSha] as const;
    const provenance = { tag: SELECTED_TAG, tagSha: fixture.tagSha, baseSha: stableSha };
    const original = resolution(work, parents, provenance, `${RESOLVED}Uncorrected resolution\n`);
    const legacyBranch = `fork-stable-sync/${SELECTED_TAG}-${stableSha.slice(0, 12)}`;
    git(work, "push", "origin", `${original}:refs/heads/${legacyBranch}`);
    const originalNumber = fixture.api.nextPullNumber++;
    const originalDraft = {
      number: originalNumber,
      user: { login: "github-actions[bot]" },
      head: { repo: { full_name: FORK }, ref: legacyBranch, sha: original },
      base: { ref: "stable", sha: stableSha },
      body: `<!-- fork-stable-sync tag=${SELECTED_TAG} tag-sha=${fixture.tagSha} base-sha=${stableSha} candidate-sha=${original} publish-run=1400 publish-attempt=1 -->`,
      state: "open" as const,
      draft: true,
      merged: false,
      html_url: `https://github.com/${FORK}/pull/${originalNumber}`,
    };
    const savedDraft = structuredClone(originalDraft);
    fixture.api.pulls.push(originalDraft);
    const pinned = resolution(work, parents, provenance);
    const pin = { ...handoff, FORK_SOURCE_HANDOFF_RESOLUTION: pinned };

    const published = await fixture.runWithEnv(
      {
        ...pin,
        GITHUB_RUN_ID: "1401",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_SERVER_URL: "https://github.com",
        FORK_STABLE_SYNC_EXPECTED_BASE: stableSha,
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
      validation_run_id: 1401,
      validation_attempt: 1,
    };
    expect(output).toMatchObject({
      outcome: "candidate-pull-request",
      candidate_sha: pinned,
      base_sha: stableSha,
      tag: SELECTED_TAG,
      branch: `${legacyBranch}-${pinned}`,
    });
    expect(output.pull_number).not.toBe(savedDraft.number);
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

    pull.head.ref = `${legacyBranch}-${original}`;
    const mismatched = await fixture.runWithEnv(
      pin,
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      stableSha,
    );
    expect(mismatched.status).not.toBe(0);
    expect(mismatched.stderr).toContain("incomplete or inconsistent candidate provenance");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(stableSha);
    pull.head.ref = output.branch;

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
    expect(originalDraft).toEqual(savedDraft);
    expect(git(fixture.forkBare, "rev-parse", `refs/heads/${legacyBranch}`)).toBe(original);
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

// INFI-194: only the failed attempt still recorded on draft #44 can be replaced.
const draftPublisher = "49776409041";

// The interrupted source handoff already has a draft and a published resolution. Losing either
// must not turn recovery into permission to publish a new candidate.
async function recoveryFixture() {
  const fixture = await createFixture();
  const { work, stableSha } = conflictingStable(fixture);
  const head = resolution(work, [stableSha, fixture.tagSha], {
    tag: SELECTED_TAG,
    tagSha: fixture.tagSha,
    baseSha: stableSha,
  });
  const branch = `fork-stable-sync/${SELECTED_TAG}-${stableSha.slice(0, 12)}-${head}`;
  git(work, "push", "origin", `${head}:refs/heads/${branch}`);
  const draft: Fixture["api"]["pulls"][number] = {
    number: 44,
    user: { login: "github-actions[bot]" },
    head: { repo: { full_name: FORK }, ref: branch, sha: head },
    base: { ref: "stable", sha: stableSha, repo: { full_name: FORK } },
    body: `Keep this note.\n<!-- fork-stable-sync tag=${SELECTED_TAG} tag-sha=${fixture.tagSha} base-sha=${stableSha} candidate-sha=${head} publish-run=${draftPublisher} publish-attempt=1 -->`,
    state: "open",
    draft: true,
    merged: false,
    html_url: `https://github.com/${FORK}/pull/44`,
  };
  fixture.api.pulls.push(draft);
  const workflow = loadYamlFile(".github/workflows/fork-stable-sync.yml") as {
    env: Record<string, string>;
  };
  const env = {
    ...workflow.env,
    ...handoff,
    FORK_STABLE_SYNC_PUBLISH: "",
    FORK_SOURCE_HANDOFF_RESOLUTION: head,
    FORK_STABLE_SYNC_EXPECTED_BASE: stableSha,
    GITHUB_RUN_ID: "1500",
    GITHUB_RUN_ATTEMPT: "1",
  };
  const recover = () => fixture.runWithEnv(env, "--publish");
  const dispatch = () =>
    fixture.runWithEnv(env, "--dispatch-candidate-checks", "44", head, stableSha, branch);
  const writes = () =>
    fixture.api.requests
      .filter(({ method }) => method !== "GET")
      .map(({ method, path }) => `${method} ${path.replace(`/repos/${FORK}/`, "")}`);
  return { fixture, draft, recover, dispatch, writes, head, branch, env };
}

describe("existing-draft recovery", () => {
  it.each([
    "missing branch",
    "moved branch",
    "missing pull",
    "replacement pull",
    "wrong number",
    "not a draft",
    "closed",
    "different owner",
    "different head repo",
    "different base repo",
    "different branch",
    "different head",
    "different base",
    "different target",
    "different publisher",
    "different attempt",
    "missing publisher",
  ])("refuses %s before writing", async (drift) => {
    const { fixture, draft, recover, writes, branch } = await recoveryFixture();
    const ref = `refs/heads/${branch}`;
    if (drift === "missing branch") git(fixture.forkBare, "update-ref", "-d", ref);
    if (drift === "moved branch") git(fixture.forkBare, "update-ref", ref, fixture.baseSha);
    if (drift === "missing pull") fixture.api.pulls.length = 0;
    if (drift === "replacement pull") draft.number = 45;
    // Drift after the list used for historical tag pins, at the authoritative read by number.
    fixture.api.afterPullRead = (pull) => {
      if (drift === "wrong number") pull.number = 45;
      if (drift === "not a draft") pull.draft = false;
      if (drift === "closed") pull.state = "closed";
      if (drift === "different owner") pull.user.login = "another-bot[bot]";
      if (drift === "different head repo") pull.head.repo.full_name = "another/fork";
      if (drift === "different base repo") pull.base.repo = { full_name: "another/fork" };
      if (drift === "different branch") pull.head.ref = branch.slice(0, -41);
      if (drift === "different head") pull.head.sha = fixture.baseSha;
      if (drift === "different base") pull.base.sha = fixture.baseSha;
      if (drift === "different target") pull.base.ref = "main";
      if (drift === "different publisher")
        pull.body = pull.body.replace(draftPublisher, "49729824952");
      if (drift === "different attempt") pull.body = pull.body.replace("attempt=1", "attempt=2");
      if (drift === "missing publisher")
        pull.body = pull.body.replace(` publish-run=${draftPublisher} publish-attempt=1`, "");
    };
    const refs = () => git(fixture.forkBare, "show-ref", "--heads");
    const before = refs();
    const result = await recover();
    expect(writes()).toEqual([]);
    expect(refs()).toBe(before);
    expect(result.status, result.stderr).toBe(1);
  });

  it("rules out general publication while recovery-only is set, even without a branch or pull", async () => {
    const { fixture, env, branch, writes } = await recoveryFixture();
    fixture.api.pulls.length = 0;
    git(fixture.forkBare, "update-ref", "-d", `refs/heads/${branch}`);
    const result = await fixture.runWithEnv(
      { ...env, FORK_SOURCE_HANDOFF_RECOVERY_ONLY: "true" },
      "--publish-general",
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("General publication is disabled");
    expect(writes()).toEqual([]);
    expect(
      git(fixture.forkBare, "for-each-ref", "--format=%(refname)", `refs/heads/${branch}`),
    ).toBe("");
  });

  it("rejects a rerun of the spent publisher before writing", async () => {
    const { fixture, env, writes } = await recoveryFixture();
    const result = await fixture.runWithEnv(
      { ...env, GITHUB_RUN_ID: draftPublisher, GITHUB_RUN_ATTEMPT: "2" },
      "--publish",
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Recovery needs a fresh publisher run");
    expect(writes()).toEqual([]);
  });

  it("changes only the original marker, starts a fresh check and refuses a second recovery", async () => {
    const { draft, recover, writes, head, branch } = await recoveryFixture();
    const original = draft.body;
    const result = await recover();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      created: false,
      pull_number: 44,
      candidate_sha: head,
      branch,
    });
    expect(draft.body).toBe(original.replace(draftPublisher, "1500"));
    expect((await recover()).status).toBe(1);
    expect(writes()).toEqual(["PATCH pulls/44", "POST check-runs"]);
  });

  // INFI-20: an interrupted draft write is not a receipt, even if the server applied it.
  it.each(["drop", "forbidden"] as const)(
    "diagnoses a %s recovery marker response safely",
    async (mode) => {
      const { fixture, draft, recover, writes } = await recoveryFixture();
      const original = draft.body;
      fixture.api.recoveryMarkerResponse = mode;
      const result = await recover();
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(writes()).toEqual(["PATCH pulls/44"]);
      expect(fixture.api.checkRuns).toEqual({});
      const operation = `GitHub REST write PATCH /repos/${FORK}/pulls/44`;
      if (mode === "drop") {
        expect(draft.body).toBe(original.replace(draftPublisher, "1500"));
        expect(result.stderr.trim()).toBe(
          `${operation}: fetch rejected; cause=UND_ERR_SOCKET; receipt unconfirmed.`,
        );
      } else {
        expect(draft.body).toBe(original);
        expect(result.stderr.trim()).toBe(
          `${operation}: returned HTTP 403; request-id=A123:BC45:6789:ABCD.`,
        );
      }
    },
  );

  it("rechecks the draft after the marker update before starting a check", async () => {
    const { fixture, recover, writes } = await recoveryFixture();
    fixture.api.afterPullRead = (pull) => {
      if (pull.body.includes("publish-run=1500")) pull.draft = false;
    };
    expect((await recover()).status).toBe(1);
    expect(writes()).toEqual(["PATCH pulls/44"]);
  });

  it.each(["ci", "journeys", "changed marker", "valid"])(
    "checks dispatch receipts in order: %s",
    async (scenario) => {
      const { fixture, draft, recover, dispatch, writes, env } = await recoveryFixture();
      const result = await recover();
      expect(result.status, result.stderr).toBe(0);
      fixture.api.dispatchReceipt = (workflow, id) => {
        if (scenario === "changed marker")
          draft.body = draft.body.replace("publish-run=1500", "publish-run=1501");
        if (workflow === scenario) return workflow === "ci" ? {} : { workflow_run_id: true };
        return { workflow_run_id: id };
      };
      const dispatched = await dispatch();
      const expected = [
        "PATCH pulls/44",
        "POST check-runs",
        "POST actions/workflows/ci.yml/dispatches",
      ];
      if (scenario === "journeys" || scenario === "valid")
        expected.push("POST actions/workflows/journeys.yml/dispatches");
      expect(writes()).toEqual(expected);
      if (scenario === "valid") {
        expect(dispatched.status, dispatched.stderr).toBe(0);
        const journeys = fixture.api.requests.find(({ path }) =>
          path.endsWith("/workflows/journeys.yml/dispatches"),
        );
        expect(journeys?.body).toEqual({
          ref: draft.head.ref,
          inputs: {
            candidate_run: `fork-stable-sync-44-${draft.head.sha.slice(0, 12)}-1500-1-journeys`,
            files:
              "tests/e2e/secret-ask.spec.ts tests/e2e/secret-project.spec.ts tests/e2e/secrets-signed-removals.spec.ts",
            platforms: "both",
            mac_runner: "mini-mac-journeys",
            base: draft.base.sha,
          },
          return_run_details: true,
        });
        const receipts = JSON.parse(dispatched.stdout);
        expect(receipts).toMatchObject({ ci_run_id: 9001, journeys_run_id: 9002 });
        createPullMergeRef(fixture, draft);
        const published = JSON.parse(result.stdout);
        const recorded = await recordCandidateCheck(
          fixture,
          { ...published, validation_run_id: 1500, validation_attempt: 1 },
          receipts,
          env,
        );
        expect(recorded.status, recorded.stderr).toBe(0);
        expect(writes()).toEqual([...expected, `PATCH check-runs/${published.candidate_check_id}`]);
        expect(fixture.api.checkRuns[draft.head.sha]?.at(-1)?.conclusion).toBe("success");
      } else {
        expect(dispatched.status).toBe(1);
        expect(dispatched.stdout).toBe("");
        if (scenario !== "changed marker")
          expect(dispatched.stderr).toContain(`${scenario}.yml workflow run ID`);
      }
    },
  );
});

// INFI-196: stable moved past draft #44's base, so the reviewed resolution of the same tag onto the
// new tip gets a bot draft of its own, while #44 keeps its earlier resolution untouched.
async function pinnedFixture() {
  const fixture = await createFixture();
  const { work, stableSha } = conflictingStable(fixture);
  const provenance = { tag: SELECTED_TAG, tagSha: fixture.tagSha, baseSha: stableSha };
  const head = resolution(work, [stableSha, fixture.tagSha], provenance);
  const branch = `fork-stable-sync/${SELECTED_TAG}-${stableSha.slice(0, 12)}-${head}`;
  git(work, "push", "origin", `${head}:refs/heads/${branch}`);
  const earlier = resolution(
    work,
    [stableSha, fixture.tagSha],
    provenance,
    `${RESOLVED}Earlier resolution\n`,
  );
  const earlierBranch = `fork-stable-sync/${SELECTED_TAG}-${stableSha.slice(0, 12)}-${earlier}`;
  git(work, "push", "origin", `${earlier}:refs/heads/${earlierBranch}`);
  const draft44: Fixture["api"]["pulls"][number] = {
    number: 44,
    user: { login: "github-actions[bot]" },
    head: { repo: { full_name: FORK }, ref: earlierBranch, sha: earlier },
    base: { ref: "stable", sha: stableSha, repo: { full_name: FORK } },
    body: `<!-- fork-stable-sync tag=${SELECTED_TAG} tag-sha=${fixture.tagSha} base-sha=${stableSha} candidate-sha=${earlier} publish-run=${draftPublisher} publish-attempt=1 -->`,
    state: "open",
    draft: true,
    merged: false,
    html_url: `https://github.com/${FORK}/pull/44`,
  };
  fixture.api.pulls.push(draft44);
  const workflow = loadYamlFile(".github/workflows/fork-stable-sync.yml") as {
    env: Record<string, string>;
  };
  const env = {
    ...workflow.env,
    ...handoff,
    FORK_STABLE_SYNC_PUBLISH: "",
    FORK_SOURCE_HANDOFF_RESOLUTION: head,
    FORK_STABLE_SYNC_EXPECTED_BASE: stableSha,
    GITHUB_RUN_ID: "1600",
    GITHUB_RUN_ATTEMPT: "1",
  };
  const writes = () =>
    fixture.api.requests
      .filter(({ method }) => method !== "GET")
      .map(({ method, path }) => `${method} ${path.replace(`/repos/${FORK}/`, "")}`);
  const refs = () => git(fixture.forkBare, "show-ref", "--heads");
  return { fixture, env, head, branch, earlier, stableSha, draft44, writes, refs };
}

type PinnedOutput = {
  pull_number: number;
  candidate_sha: string;
  base_sha: string;
  branch: string;
  candidate_check_id: number;
};

describe("a pinned resolution published as a new draft", () => {
  it("opens a bot draft from the kept branch, leaves #44 as it is and sends its journeys to the Mac", async () => {
    const { fixture, env, head, branch, stableSha, draft44, writes, refs } = await pinnedFixture();
    const saved44 = structuredClone(draft44);
    const before = refs();
    const published = await fixture.runWithEnv(env, "--publish-pinned");
    expect(published.status, published.stderr).toBe(0);
    const output = JSON.parse(published.stdout) as PinnedOutput;
    expect(output).toMatchObject({
      outcome: "candidate-pull-request",
      created: true,
      candidate_sha: head,
      base_sha: stableSha,
      branch,
    });
    expect(output.pull_number).not.toBe(44);
    expect(refs()).toBe(before);
    const pull = fixture.api.pulls.find(({ number }) => number === output.pull_number);
    if (!pull) throw new Error("The fixture did not record the new draft.");
    expect(pull).toMatchObject({
      draft: true,
      user: { login: "github-actions[bot]" },
      head: { ref: branch, sha: head },
      base: { ref: "stable", sha: stableSha },
    });
    expect(pull.body).toContain(`candidate-sha=${head} publish-run=1600 publish-attempt=1`);

    const dispatched = await fixture.runWithEnv(
      env,
      "--dispatch-candidate-checks",
      String(output.pull_number),
      head,
      stableSha,
      branch,
    );
    expect(dispatched.status, dispatched.stderr).toBe(0);
    const journeys = fixture.api.requests.find(({ path }) =>
      path.endsWith("/workflows/journeys.yml/dispatches"),
    );
    expect(journeys?.body).toEqual({
      ref: branch,
      inputs: {
        candidate_run: `fork-stable-sync-${output.pull_number}-${head.slice(0, 12)}-1600-1-journeys`,
        files:
          "tests/e2e/secret-ask.spec.ts tests/e2e/secret-project.spec.ts tests/e2e/secrets-signed-removals.spec.ts",
        platforms: "both",
        mac_runner: "mini-mac-journeys",
        base: stableSha,
      },
      return_run_details: true,
    });
    createPullMergeRef(fixture, pull);
    const recorded = await recordCandidateCheck(
      fixture,
      { ...output, validation_run_id: 1600, validation_attempt: 1 },
      JSON.parse(dispatched.stdout),
      env,
    );
    expect(recorded.status, recorded.stderr).toBe(0);
    expect(writes()).toEqual([
      "POST pulls",
      "POST check-runs",
      "POST actions/workflows/ci.yml/dispatches",
      "POST actions/workflows/journeys.yml/dispatches",
      `PATCH check-runs/${output.candidate_check_id}`,
    ]);
    expect(fixture.api.checkRuns[head]?.at(-1)?.conclusion).toBe("success");
    expect(draft44).toEqual(saved44);
  });

  // The pinned route only ever opens a fresh bot draft: it never pushes the branch and never
  // rewrites the marker of a draft already open on it.
  it.each(["missing branch", "moved branch", "open draft", "spent publisher", "another base"])(
    "refuses a %s before writing",
    async (drift) => {
      const { fixture, env, head, branch, earlier, draft44, writes, refs } = await pinnedFixture();
      const ref = `refs/heads/${branch}`;
      let run: NodeJS.ProcessEnv = env;
      if (drift === "missing branch") git(fixture.forkBare, "update-ref", "-d", ref);
      if (drift === "moved branch") git(fixture.forkBare, "update-ref", ref, earlier);
      if (drift === "open draft")
        fixture.api.pulls.push({
          ...structuredClone(draft44),
          number: 45,
          head: { ...draft44.head, ref: branch, sha: head },
          body: draft44.body.replace(`candidate-sha=${earlier}`, `candidate-sha=${head}`),
          html_url: `https://github.com/${FORK}/pull/45`,
        });
      if (drift === "spent publisher")
        run = { ...env, GITHUB_RUN_ID: draftPublisher, GITHUB_RUN_ATTEMPT: "2" };
      if (drift === "another base")
        run = { ...env, FORK_STABLE_SYNC_EXPECTED_BASE: fixture.baseSha };
      const before = refs();
      const pulls = fixture.api.pulls.length;
      const result = await fixture.runWithEnv(run, "--publish-pinned");
      expect(result.status, result.stderr).toBe(1);
      if (drift === "missing branch") expect(result.stderr).toContain("never pushes it");
      if (drift === "open draft") expect(result.stderr).toContain("#45 is already open");
      expect(writes()).toEqual([]);
      expect(refs()).toBe(before);
      expect(fixture.api.pulls).toHaveLength(pulls);
    },
  );

  it("refuses a merge Git makes alone, which is not the pinned resolution", async () => {
    const fixture = await createFixture();
    const result = await fixture.runWithEnv(
      {
        ...handoff,
        FORK_SOURCE_HANDOFF_RESOLUTION: "e".repeat(40),
        FORK_STABLE_SYNC_EXPECTED_BASE: fixture.baseSha,
        GITHUB_RUN_ID: "1601",
        GITHUB_RUN_ATTEMPT: "1",
      },
      "--publish-pinned",
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Only the reviewed resolution pinned on main");
    expect(fixture.api.requests.every(({ method }) => method === "GET")).toBe(true);
    expect(
      git(fixture.forkBare, "for-each-ref", "--format=%(refname)", "refs/heads/fork-stable-sync/"),
    ).toBe("");
  });

  it.each(["ci", "changed marker"])(
    "stops before the journeys on a %s receipt",
    async (scenario) => {
      const { fixture, env, head, branch, stableSha, writes } = await pinnedFixture();
      const published = await fixture.runWithEnv(env, "--publish-pinned");
      expect(published.status, published.stderr).toBe(0);
      const output = JSON.parse(published.stdout) as PinnedOutput;
      const pull = fixture.api.pulls.find(({ number }) => number === output.pull_number);
      if (!pull) throw new Error("The fixture did not record the new draft.");
      fixture.api.dispatchReceipt = (workflow, id) => {
        if (scenario === "changed marker")
          pull.body = pull.body.replace("publish-run=1600", "publish-run=1601");
        return scenario === "ci" && workflow === "ci" ? {} : { workflow_run_id: id };
      };
      const dispatched = await fixture.runWithEnv(
        env,
        "--dispatch-candidate-checks",
        String(output.pull_number),
        head,
        stableSha,
        branch,
      );
      expect(dispatched.status).toBe(1);
      expect(dispatched.stdout).toBe("");
      if (scenario === "ci") expect(dispatched.stderr).toContain("ci.yml workflow run ID");
      expect(writes()).toEqual([
        "POST pulls",
        "POST check-runs",
        "POST actions/workflows/ci.yml/dispatches",
      ]);
    },
  );
});
