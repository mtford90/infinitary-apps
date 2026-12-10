import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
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
import { jobStarts, loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

const UPSTREAM = "infinitary-labs/infinitary-apps";
const FORK = "mtford90/infinitary-apps";
const BASE_TAG = "v0.8.17";
const SELECTED_TAG = "v0.8.18";
const UPSTREAM_URL = `https://github.com/${UPSTREAM}.git`;
const SCRIPT = fileURLToPath(new URL("../scripts/fork-stable-sync.mjs", import.meta.url));
const CANDIDATE_CHECK = "Fork stable sync · Candidate validation";
const CI_WORKFLOW_PATH = ".github/workflows/ci.yml";
const JOURNEYS_WORKFLOW_PATH = ".github/workflows/journeys.yml";
const gitHome = scratchDir("fork-stable-sync-git-home-");
const emptyHooks = join(gitHome, "empty-hooks");
const emptyTemplates = join(gitHome, "empty-templates");
mkdirSync(emptyHooks);
mkdirSync(emptyTemplates);
const servers: Server[] = [];

function cleanGitEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...overrides };
  delete env.GIT_AUTHOR_NAME;
  delete env.GIT_AUTHOR_EMAIL;
  delete env.GIT_COMMITTER_NAME;
  delete env.GIT_COMMITTER_EMAIL;
  delete env.GIT_CONFIG_PARAMETERS;
  for (let index = 0; index < 100; index += 1) {
    delete env[`GIT_CONFIG_KEY_${index}`];
    delete env[`GIT_CONFIG_VALUE_${index}`];
  }
  env.HOME = gitHome;
  env.USERPROFILE = gitHome;
  env.XDG_CONFIG_HOME = gitHome;
  env.GIT_CONFIG_GLOBAL = join(gitHome, "global.gitconfig");
  env.GIT_CONFIG_SYSTEM = join(gitHome, "system.gitconfig");
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_TEMPLATE_DIR = emptyTemplates;
  env.GIT_CONFIG_COUNT = "4";
  env.GIT_CONFIG_KEY_0 = "commit.gpgsign";
  env.GIT_CONFIG_VALUE_0 = "false";
  env.GIT_CONFIG_KEY_1 = "tag.gpgSign";
  env.GIT_CONFIG_VALUE_1 = "false";
  env.GIT_CONFIG_KEY_2 = "core.hooksPath";
  env.GIT_CONFIG_VALUE_2 = emptyHooks;
  env.GIT_CONFIG_KEY_3 = "init.templateDir";
  env.GIT_CONFIG_VALUE_3 = emptyTemplates;
  return env;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: cleanGitEnv(),
  }).trim();
}

function commit(cwd: string, message: string, path: string, contents: string): string {
  const target = join(cwd, path);
  mkdirSync(target.slice(0, target.lastIndexOf("/")), { recursive: true });
  writeFileSync(target, contents);
  git(cwd, "add", path);
  git(
    cwd,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit",
    "-m",
    message,
  );
  return git(cwd, "rev-parse", "HEAD");
}

type Release = { tag_name: string; draft: boolean; prerelease: boolean; published_at: string };
type CandidatePull = {
  number: number;
  user: { login: string };
  head: { repo: { full_name: string }; ref: string; sha: string };
  base: { ref: string; sha: string };
  body: string;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  html_url: string;
};
type CheckRun = {
  name: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  started_at: string;
  external_id?: string;
  app?: { slug: string };
  output?: { summary: string; title?: string };
};
type WorkflowRun = {
  id: number;
  run_attempt: number;
  path: string;
  event: string;
  head_sha: string;
  head_branch: string;
  display_title: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
};
type WorkflowJob = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  steps: { name: string; status: string; conclusion: string | null }[];
};
type SyncFixture = {
  root: string;
  upstreamBare: string;
  upstreamWork: string;
  forkBare: string;
  forkWork: string;
  baselineSha: string;
  baseSha: string;
  tagSha: string;
  releases: Release[];
  api: {
    branchSha: string;
    branchReads: string[];
    pulls: CandidatePull[];
    commits: Record<string, string>;
    requests: { method: string; path: string; body?: Record<string, unknown> }[];
    checkRuns: Record<string, CheckRun[]>;
    workflowRuns: Record<string, WorkflowRun[]>;
    workflowJobs: Record<number, WorkflowJob[]>;
    workflowConclusions: Record<string, string | null>;
    suppressedWorkflowDispatches: Set<string>;
    afterBranchRead?: (sha: string) => void | Promise<void>;
    nextPullNumber: number;
    nextRunId: number;
  };
  run: (...args: string[]) => Promise<{ status: number | null; stdout: string; stderr: string }>;
  runWithEnv: (
    overrides: NodeJS.ProcessEnv,
    ...args: string[]
  ) => Promise<{ status: number | null; stdout: string; stderr: string }>;
};

async function requestJson(
  request: import("node:http").IncomingMessage,
): Promise<Record<string, unknown> | undefined> {
  let text = "";
  for await (const chunk of request) text += chunk.toString();
  return text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
}

async function createFixture(): Promise<SyncFixture> {
  const root = scratchDir("fork-stable-sync-");
  const upstreamWork = join(root, "upstream-work");
  const upstreamBare = join(root, "upstream.git");
  const forkBare = join(root, "fork.git");
  const forkWork = join(root, "fork-work");
  execFileSync("git", ["init", "--initial-branch=main", upstreamWork], { env: cleanGitEnv() });
  const baselineSha = commit(
    upstreamWork,
    "chore: establish the upstream stable baseline",
    "package.json",
    '{"version":"0.1.30"}\n',
  );
  git(upstreamWork, "tag", BASE_TAG, baselineSha);
  const tagSha = commit(
    upstreamWork,
    "feat: update the upstream stable source",
    "src/upstream.txt",
    "upstream stable 0.8.18\n",
  );
  git(upstreamWork, "tag", SELECTED_TAG, tagSha);
  execFileSync("git", ["init", "--bare", "--initial-branch=main", upstreamBare], {
    env: cleanGitEnv(),
  });
  git(upstreamWork, "remote", "add", "upstream", upstreamBare);
  git(upstreamWork, "push", "upstream", "main", "--tags");
  execFileSync("git", ["clone", "--quiet", "--bare", upstreamBare, forkBare], {
    env: cleanGitEnv(),
  });
  execFileSync("git", ["--git-dir", forkBare, "update-ref", "refs/heads/stable", baselineSha], {
    env: cleanGitEnv(),
  });
  execFileSync("git", ["clone", "--quiet", forkBare, forkWork], { env: cleanGitEnv() });
  git(forkWork, "checkout", "--quiet", "-b", "stable-advance", baselineSha);
  const baseSha = commit(
    forkWork,
    "chore: retain the independent fork stable change",
    "src/fork-stable.txt",
    "fork stable change\n",
  );
  git(forkWork, "push", "origin", `${baseSha}:refs/heads/stable`);

  const api: SyncFixture["api"] = {
    branchSha: baseSha,
    branchReads: [],
    pulls: [],
    commits: {},
    requests: [],
    checkRuns: {},
    workflowRuns: {},
    workflowJobs: {},
    workflowConclusions: {},
    suppressedWorkflowDispatches: new Set(),
    nextPullNumber: 41,
    nextRunId: 9001,
  };
  const releases: Release[] = [
    {
      tag_name: SELECTED_TAG,
      draft: false,
      prerelease: false,
      published_at: "2026-12-09T00:00:00Z",
    },
    { tag_name: BASE_TAG, draft: false, prerelease: false, published_at: "2026-12-08T00:00:00Z" },
  ];
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const method = request.method ?? "GET";
      const body = method === "GET" ? undefined : await requestJson(request);
      api.requests.push({
        method,
        path: `${url.pathname}${url.search}`,
        ...(body ? { body } : {}),
      });
      const json = (value: unknown, status = 200) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(value));
      };
      const noContent = () => {
        response.writeHead(204);
        response.end();
      };
      if (url.pathname === `/repos/${UPSTREAM}/releases`) return json(releases);
      if (url.pathname === `/repos/${FORK}/branches/stable`) {
        const sha = api.branchReads.shift() ?? api.branchSha;
        json({ commit: { sha } });
        if (api.afterBranchRead) {
          const afterRead = api.afterBranchRead;
          api.afterBranchRead = undefined;
          queueMicrotask(() => {
            void afterRead(sha);
          });
        }
        return;
      }
      if (url.pathname === `/repos/${FORK}/pulls` && method === "GET") {
        const state = url.searchParams.get("state");
        return json(api.pulls.filter((pull) => state === "all" || pull.state === state));
      }
      if (url.pathname === `/repos/${FORK}/pulls` && method === "POST") {
        const details = body ?? {};
        const branch = String(details.head);
        const headSha = git(forkBare, "rev-parse", `refs/heads/${branch}`);
        const pull: CandidatePull = {
          number: api.nextPullNumber++,
          user: { login: "github-actions[bot]" },
          head: { repo: { full_name: FORK }, ref: branch, sha: headSha },
          base: { ref: String(details.base), sha: api.branchSha },
          body: String(details.body),
          state: "open",
          draft: details.draft === true,
          merged: false,
          html_url: `https://github.com/${FORK}/pull/41`,
        };
        api.pulls.push(pull);
        return json(pull, 201);
      }
      const pullMatch = new RegExp(`^/repos/${FORK}/pulls/(\\d+)$`).exec(url.pathname);
      if (pullMatch && method === "GET") {
        const pull = api.pulls.find((item) => item.number === Number(pullMatch[1]));
        return pull ? json(pull) : json({ message: "Not Found" }, 404);
      }
      if (url.pathname === `/repos/${FORK}/actions/runs` && method === "GET") {
        const sha = url.searchParams.get("head_sha") ?? "";
        const event = url.searchParams.get("event");
        return json({
          workflow_runs: (api.workflowRuns[sha] ?? []).filter(
            (run) => !event || run.event === event,
          ),
        });
      }
      const workflowDispatchMatch = new RegExp(
        `^/repos/${FORK}/actions/workflows/(ci|journeys)\\.yml/dispatches$`,
      ).exec(url.pathname);
      const workflowName = workflowDispatchMatch?.[1];
      if ((workflowName === "ci" || workflowName === "journeys") && method === "POST") {
        if (api.suppressedWorkflowDispatches.has(workflowName)) return noContent();
        const ref = String(body?.ref ?? "");
        const headSha = git(forkBare, "rev-parse", `refs/heads/${ref}`);
        const path = workflowName === "ci" ? CI_WORKFLOW_PATH : JOURNEYS_WORKFLOW_PATH;
        const id = api.nextRunId++;
        const run: WorkflowRun = {
          id,
          run_attempt: 1,
          path,
          event: "workflow_dispatch",
          head_sha: headSha,
          head_branch: ref,
          display_title: `Fork stable candidate · ${String((body?.inputs as Record<string, unknown> | undefined)?.candidate_run ?? "")}`,
          status: "completed",
          conclusion: api.workflowConclusions[workflowName] ?? "success",
          created_at: `2026-12-10T12:${String(id % 60).padStart(2, "0")}:00Z`,
          html_url: `https://github.com/${FORK}/actions/runs/${id}`,
        };
        api.workflowRuns[headSha] ??= [];
        api.workflowRuns[headSha].push(run);
        api.workflowJobs[id] = workflowName === "ci"
          ? [{
              id: id * 10,
              name: "Manual request · Build (Linux)",
              status: "completed",
              conclusion: "success",
              steps: [{ name: "Build the app", status: "completed", conclusion: "success" }],
            }]
          : [];
        return noContent();
      }
      const actionJobsMatch = new RegExp(`^/repos/${FORK}/actions/runs/(\\d+)/jobs$`).exec(url.pathname);
      if (actionJobsMatch && method === "GET") {
        const id = Number(actionJobsMatch[1]);
        return json({ jobs: api.workflowJobs[id] ?? [] });
      }
      const actionRunMatch = new RegExp(`^/repos/${FORK}/actions/runs/(\\d+)$`).exec(url.pathname);
      if (actionRunMatch && method === "GET") {
        const id = Number(actionRunMatch[1]);
        const run = Object.values(api.workflowRuns)
          .flat()
          .find((candidate) => candidate.id === id);
        return run ? json(run) : json({ message: "Not Found" }, 404);
      }
      const checkRunMatch = new RegExp(`^/repos/${FORK}/commits/([0-9a-f]{40})/check-runs$`).exec(
        url.pathname,
      );
      const checkSha = checkRunMatch?.[1];
      if (checkSha && method === "GET") {
        return json({
          total_count: api.checkRuns[checkSha]?.length ?? 0,
          check_runs: api.checkRuns[checkSha] ?? [],
        });
      }
      if (url.pathname === `/repos/${FORK}/check-runs` && method === "POST") {
        const check = { ...(body as unknown as CheckRun), app: { slug: "github-actions" } };
        const runs = api.checkRuns[check.head_sha] ?? [];
        api.checkRuns[check.head_sha] = runs;
        runs.push(check);
        return json(check, 201);
      }
      const commitPath = `/repos/${FORK}/commits/`;
      if (url.pathname.startsWith(commitPath)) {
        const sha = url.pathname.slice(commitPath.length);
        const message = api.commits[sha] ?? git(forkBare, "show", "-s", "--format=%B", sha);
        const parents = git(forkBare, "show", "-s", "--format=%P", sha)
          .split(" ")
          .filter(Boolean)
          .map((parentSha) => ({ sha: parentSha }));
        return json({ commit: { message }, parents });
      }
      noContent();
    })().catch((error) => {
      if (response.headersSent) return response.end();
      response.writeHead(500, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ message: error instanceof Error ? error.message : String(error) }),
      );
    });
  });
  server.keepAliveTimeout = 0;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address() as AddressInfo;
  const apiUrl = `http://127.0.0.1:${address.port}`;
  const runWithEnv = (overrides: NodeJS.ProcessEnv, ...args: string[]) => {
    const env = cleanGitEnv(overrides);
    if (overrides.GITHUB_REPOSITORY === undefined) env.GITHUB_REPOSITORY = FORK;
    if (overrides.GITHUB_REF === undefined) env.GITHUB_REF = "refs/heads/main";
    if (overrides.GITHUB_SHA === undefined) env.GITHUB_SHA = git(forkWork, "rev-parse", "HEAD");
    if (overrides.GITHUB_EVENT_NAME === undefined) env.GITHUB_EVENT_NAME = "workflow_dispatch";
    if (overrides.GITHUB_BASE_REF === undefined) env.GITHUB_BASE_REF = "stable";
    env.GITHUB_API_URL = apiUrl;
    delete env.GITHUB_TOKEN;
    env.GIT_CONFIG_COUNT = "5";
    env.GIT_CONFIG_KEY_4 = `url.${pathToFileURL(upstreamBare).href}.insteadOf`;
    env.GIT_CONFIG_VALUE_4 = UPSTREAM_URL;
    return new Promise<{ status: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(process.execPath, [SCRIPT, ...args], {
          cwd: forkWork,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        if (!child.stdout || !child.stderr) {
          child.kill();
          reject(new Error("The sync script process did not expose captured output."));
          return;
        }
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      },
    );
  };
  return {
    root,
    upstreamBare,
    upstreamWork,
    forkBare,
    forkWork,
    baselineSha,
    baseSha,
    tagSha,
    releases,
    api,
    run: (...args) => runWithEnv({}, ...args),
    runWithEnv,
  };
}

function passingChecks(sha: string, names: readonly string[]): CheckRun[] {
  return names.map((name) => ({
    name,
    head_sha: sha,
    status: "completed",
    conclusion: "success",
    started_at: "2026-12-10T12:00:00Z",
    app: { slug: "github-actions" },
  }));
}

async function publish(fixture: SyncFixture) {
  const result = await fixture.runWithEnv(
    { GITHUB_EVENT_NAME: "schedule", FORK_STABLE_SYNC_PUBLISH: "true" },
    "--publish",
  );
  expect(result.status, result.stderr).toBe(0);
  const output = JSON.parse(result.stdout.trim()) as {
    outcome: string;
    pull_number: number;
    candidate_sha: string;
    base_sha: string;
    tag_sha: string;
    branch: string;
  };
  const pull = fixture.api.pulls.find((item) => item.number === output.pull_number);
  if (!pull) throw new Error("The fixture did not record the candidate pull request.");
  return { output, pull };
}

async function dispatchCandidateChecks(
  fixture: SyncFixture,
  output: { pull_number: number; candidate_sha: string; base_sha: string; branch: string },
) {
  const result = await fixture.runWithEnv(
    {
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_RUN_ID: "1200",
      GITHUB_RUN_ATTEMPT: "1",
      FORK_STABLE_SYNC_PUBLISH: "true",
    },
    "--dispatch-candidate-checks",
    String(output.pull_number),
    output.candidate_sha,
    output.base_sha,
    output.branch,
  );
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout.trim()) as {
    ci_baseline: string;
    journeys_baseline: string;
    ci_run_key: string;
    journeys_run_key: string;
  };
}

async function recordCandidateCheck(
  fixture: SyncFixture,
  output: { pull_number: number; candidate_sha: string; base_sha: string; branch: string },
  baselines: {
    ci_baseline: string;
    journeys_baseline: string;
    ci_run_key: string;
    journeys_run_key: string;
  },
  runId = "1234",
) {
  return fixture.runWithEnv(
    {
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_RUN_ID: runId,
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_SERVER_URL: "https://github.com",
      FORK_STABLE_SYNC_PUBLISH: "true",
    },
    "--record-candidate-check",
    String(output.pull_number),
    output.candidate_sha,
    output.base_sha,
    output.branch,
    baselines.ci_baseline,
    baselines.journeys_baseline,
    baselines.ci_run_key,
    baselines.journeys_run_key,
  );
}

function createPullMergeRef(fixture: SyncFixture, pull: CandidatePull): string {
  const mergeWork = join(fixture.root, `pull-${pull.number}-merge`);
  execFileSync("git", ["clone", "--quiet", fixture.forkBare, mergeWork], { env: cleanGitEnv() });
  git(mergeWork, "checkout", "--quiet", "-b", "pull-merge", "refs/remotes/origin/stable");
  git(mergeWork, "merge", "--no-ff", "--no-commit", pull.head.sha);
  git(
    mergeWork,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit",
    "-m",
    "candidate pull request merge ref",
  );
  const mergeSha = git(mergeWork, "rev-parse", "HEAD");
  git(mergeWork, "push", "origin", `${mergeSha}:refs/pull/${pull.number}/merge`);
  return mergeSha;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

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
    git(fixture.forkWork, "fetch", fixture.upstreamBare, `refs/tags/${unpublishedTag}:refs/tags/${unpublishedTag}`);
    git(fixture.forkWork, "checkout", "--quiet", "-b", "stable-with-unpublished-tag", fixture.baseSha);
    git(fixture.forkWork, "merge", "--no-ff", "--no-edit", unpublishedSha);
    const integratedSha = git(fixture.forkWork, "rev-parse", "HEAD");
    git(fixture.forkWork, "push", "origin", `${integratedSha}:refs/heads/stable`);
    fixture.api.branchSha = integratedSha;

    const result = await fixture.run("--dry-run");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`Selected ${SELECTED_TAG} regresses behind fork stable ${unpublishedTag}`);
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
      { GITHUB_EVENT_NAME: "schedule", FORK_STABLE_SYNC_PUBLISH: "true" },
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
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    expect(git(fixture.forkBare, "rev-parse", `refs/heads/${pull.head.ref}`)).toBe(
      output.candidate_sha,
    );
    expect(
      fixture.api.requests
        .filter((request) => request.method !== "GET")
        .map((request) => request.path),
    ).toEqual([`/repos/${FORK}/pulls`]);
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
    const recorded = await recordCandidateCheck(fixture, output, baselines, "1234");
    expect(recorded.status, recorded.stderr).toBe(0);
    const result = fixture.api.checkRuns[output.candidate_sha]?.at(-1);
    const runPrefix = `fork-stable-sync-${pull.number}-${output.candidate_sha.slice(0, 12)}-1200-1`;
    expect(result).toMatchObject({
      name: CANDIDATE_CHECK,
      head_sha: output.candidate_sha,
      status: "completed",
      conclusion: "success",
      app: { slug: "github-actions" },
      external_id: JSON.stringify({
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
    const writes = fixture.api.requests.filter((request) => request.method === "POST");
    expect(writes.map((request) => request.path)).toEqual([
      `/repos/${FORK}/pulls`,
      `/repos/${FORK}/actions/workflows/ci.yml/dispatches`,
      `/repos/${FORK}/actions/workflows/journeys.yml/dispatches`,
      `/repos/${FORK}/check-runs`,
    ]);
    expect(writes[1]?.body).toEqual({
      ref: output.branch,
      inputs: { candidate_run: `${runPrefix}-ci` },
    });
    expect(writes[2]?.body).toEqual({
      ref: output.branch,
      inputs: {
        candidate_run: `${runPrefix}-journeys`,
        files:
          "tests/e2e/secret-ask.spec.ts tests/e2e/secret-project.spec.ts tests/e2e/secrets-signed-removals.spec.ts",
        platforms: "both",
        base: output.base_sha,
      },
    });
  });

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
      fixture.api.requests.slice(requestsBeforeValidation).every((request) => request.method === "GET"),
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
    const recorded = await recordCandidateCheck(fixture, output, baselines, "1235");
    expect(recorded.status, recorded.stderr).toBe(0);
    expect(fixture.api.checkRuns[output.candidate_sha]?.at(-1)).toMatchObject({
      conclusion: "failure",
    });
    expect(fixture.api.checkRuns[output.candidate_sha]?.at(-1)?.output?.summary).toContain(
      "Fork stable moved",
    );
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(movedSha);
  });

  it("merges only after exact candidate and combined-tree checks, preserving ancestry and provenance", async () => {
    const fixture = await createFixture();
    const { output, pull } = await publish(fixture);
    createPullMergeRef(fixture, pull);
    const baselines = await dispatchCandidateChecks(fixture, output);
    const candidateResult = await recordCandidateCheck(fixture, output, baselines, "1236");
    expect(candidateResult.status, candidateResult.stderr).toBe(0);

    const result = await fixture.runWithEnv(
      { FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({
      outcome: "merged",
      pull_number: pull.number,
      landed_stable_sha: output.candidate_sha,
      base_sha: fixture.baseSha,
      tag: SELECTED_TAG,
      tag_sha: fixture.tagSha,
    });
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(output.candidate_sha);
    expect(git(fixture.forkBare, "show", "-s", "--format=%P", "refs/heads/stable")).toBe(
      `${fixture.baseSha} ${fixture.tagSha}`,
    );
    expect(git(fixture.forkBare, "show", "-s", "--format=%B", "refs/heads/stable")).toContain(
      `Upstream tag commit: ${fixture.tagSha}`,
    );
  });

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
      const recorded = await recordCandidateCheck(fixture, output, baselines, "1237");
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
        const ciRun = (fixture.api.workflowRuns[String(output.candidate_sha)] ?? []).find(
          (run) => run.path === CI_WORKFLOW_PATH,
        );
        expect(ciRun).toBeDefined();
        if (ciRun) {
          fixture.api.workflowJobs[ciRun.id] = state === "build-missing"
            ? []
            : [{
                id: ciRun.id * 10,
                name: "Manual request · Build (Linux)",
                status: "completed",
                conclusion: "success",
                steps: [{ name: "Build the app", status: "completed", conclusion: "skipped" }],
              }];
        }
      }
      const recorded = await fixture.runWithEnv(
        {
          GITHUB_EVENT_NAME: "schedule",
          GITHUB_RUN_ID: "1239",
          GITHUB_RUN_ATTEMPT: "1",
          FORK_STABLE_SYNC_PUBLISH: "true",
          FORK_STABLE_SYNC_WAIT_TIMEOUT_MS: "0",
        },
        "--record-candidate-check",
        String(pull.number),
        output.candidate_sha,
        output.base_sha,
        output.branch,
        baselines.ci_baseline,
        baselines.journeys_baseline,
        baselines.ci_run_key,
        baselines.journeys_run_key,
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
    const recorded = await recordCandidateCheck(fixture, output, baselines, "1238");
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
    fixture.api.afterBranchRead = (sha) => {
      if (sha === fixture.baseSha) {
        git(movedWork, "push", "origin", `${concurrentSha}:refs/heads/stable`);
        fixture.api.branchSha = concurrentSha;
      }
    };
    const result = await fixture.runWithEnv(
      { FORK_STABLE_SYNC_PUBLISH: "true" },
      "--merge-candidate",
      String(pull.number),
      output.candidate_sha,
      fixture.baseSha,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("stale info");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(concurrentSha);
  });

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
    execFileSync("git", ["clone", "--quiet", fixture.forkBare, reverseWork], { env: cleanGitEnv() });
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
      on: Record<string, unknown>;
      jobs: Record<
        string,
        {
          if?: string;
          permissions?: Record<string, string>;
          needs?: string[];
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
    ) =>
      jobStarts(
        workflow.jobs[job]?.if ?? "",
        { github, inputs, vars, needs },
        { success: true, failure: false, always: true, cancelled: false },
      );

    expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect((workflow.on as Record<string, unknown>).schedule).toEqual([{ cron: "17 3 * * *" }]);
    const eventShaExpression = `\${{ github.sha }}`;
    expect(workflow.jobs.preview?.steps?.[0]?.with?.ref).toBe(eventShaExpression);
    expect(workflow.jobs.publish?.steps?.[0]?.with?.ref).toBe(eventShaExpression);
    expect(workflow.jobs.merge?.steps?.[0]?.with?.ref).toBe(eventShaExpression);
    expect(workflow.jobs.publish?.permissions).toEqual({
      actions: "write",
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
    expect(starts("candidate-result", schedule, {}, {}, candidateNeeds)).toBe(false);
    expect(
      starts("candidate-result", schedule, {}, enabled, {
        publish: { result: "failure", outputs: { outcome: "candidate-pull-request" } },
      }),
    ).toBe(false);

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
});
