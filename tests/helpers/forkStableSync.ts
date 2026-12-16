import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, expect } from "vitest";
import { scratchDir } from "./scratchDirs";

export const UPSTREAM = "infinitary-labs/infinitary-apps";
export const FORK = "mtford90/infinitary-apps";
export const BASE_TAG = "v0.8.17";
export const SELECTED_TAG = "v0.8.18";
const UPSTREAM_URL = `https://github.com/${UPSTREAM}.git`;
const SCRIPT = fileURLToPath(new URL("../../scripts/fork-stable-sync.mjs", import.meta.url));
export const CANDIDATE_CHECK = "Fork stable sync · Candidate validation";
export const CI_WORKFLOW_PATH = ".github/workflows/ci.yml";
export const JOURNEYS_WORKFLOW_PATH = ".github/workflows/journeys.yml";
export const PUBLISH_RUN_TITLE = "Publish stable-tag candidate";
export const PUBLISH_JOB_NAME = "Daily · Publish draft stable-tag candidate";
const gitHome = scratchDir("fork-stable-sync-git-home-");
const emptyHooks = join(gitHome, "empty-hooks");
const emptyTemplates = join(gitHome, "empty-templates");
mkdirSync(emptyHooks);
mkdirSync(emptyTemplates);
const servers: Server[] = [];

export function cleanGitEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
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

export function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-C", cwd, ...args],
    {
      encoding: "utf8",
      env: cleanGitEnv(),
    },
  ).trim();
}

export function commit(cwd: string, message: string, path: string, contents: string): string {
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
  base: { ref: string; sha: string; repo?: { full_name: string } };
  body: string;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  html_url: string;
};
type CheckRun = {
  id?: number;
  name: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  started_at: string;
  external_id?: string;
  app?: { slug: string };
  output?: { summary: string; title?: string; text?: string };
};
type WorkflowRun = {
  id: number;
  run_attempt: number;
  run_started_at?: string | null;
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
    workflowJobs: Record<string, WorkflowJob[]>;
    publisherRuns: WorkflowRun[];
    publisherJobs: Record<string, WorkflowJob[]>;
    workflowConclusions: Record<string, string | null>;
    suppressedWorkflowDispatches: Set<string>;
    failedWorkflowDispatches: Set<string>;
    dispatchReceipt?: (workflow: string, id: number) => unknown;
    failCandidateCheckPost: boolean;
    failCandidateMarkerPatch: boolean;
    recoveryMarkerResponse?: "drop" | "forbidden";
    onCheckResponse?: (method: string, check: CheckRun) => void;
    afterPullRead?: (pull: CandidatePull) => void;
    afterPublisherJobsRead?: (runId: number, attempt: number) => void | Promise<void>;
    afterBranchRead?: (sha: string) => void | Promise<void>;
    afterWorkflowRunRead?: (run: WorkflowRun) => void | Promise<void>;
    afterJobsRead?: (runId: number, attempt: number) => void | Promise<void>;
    nextPullNumber: number;
    nextRunId: number;
    nextCheckRunId: number;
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

export async function createFixture(): Promise<SyncFixture> {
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
    publisherRuns: [],
    publisherJobs: {},
    workflowConclusions: {},
    suppressedWorkflowDispatches: new Set(),
    failedWorkflowDispatches: new Set(),
    failCandidateCheckPost: false,
    failCandidateMarkerPatch: false,
    nextPullNumber: 41,
    nextRunId: 9001,
    nextCheckRunId: 7001,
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
        const sha = api.branchReads.shift() ?? git(forkBare, "rev-parse", "refs/heads/stable");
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
          base: {
            ref: String(details.base),
            sha: git(forkBare, "rev-parse", "refs/heads/stable"),
            repo: { full_name: FORK },
          },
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
        if (!pull) return json({ message: "Not Found" }, 404);
        api.afterPullRead?.(pull);
        return json(pull);
      }
      if (pullMatch && method === "PATCH") {
        const pull = api.pulls.find((item) => item.number === Number(pullMatch[1]));
        if (!pull) return json({ message: "Not Found" }, 404);
        if (api.failCandidateMarkerPatch)
          return json({ message: "fixture candidate marker PATCH failure" }, 500);
        if (api.recoveryMarkerResponse === "forbidden") {
          response.setHeader("x-github-request-id", "A123:BC45:6789:ABCD");
          return json({ message: "The response body must not appear in stderr" }, 403);
        }
        pull.body = String(body?.body ?? "");
        if (api.recoveryMarkerResponse === "drop") return response.destroy();
        return json(pull);
      }
      if (
        url.pathname === `/repos/${FORK}/actions/workflows/fork-stable-sync.yml/runs` &&
        method === "GET"
      ) {
        const perPage = Number(url.searchParams.get("per_page") ?? 100);
        const page = Number(url.searchParams.get("page") ?? 1);
        const runs = api.publisherRuns.toSorted(
          (left, right) =>
            String(right.created_at).localeCompare(String(left.created_at)) || right.id - left.id,
        );
        // GitHub caps this branch-filtered workflow listing at 1,000 rows.
        return json({
          workflow_runs: runs.slice(0, 1000).slice((page - 1) * perPage, page * perPage),
        });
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
        const ref = String(body?.ref ?? "");
        const headSha = git(forkBare, "rev-parse", `refs/heads/${ref}`);
        const path = workflowName === "ci" ? CI_WORKFLOW_PATH : JOURNEYS_WORKFLOW_PATH;
        const id = api.nextRunId++;
        const runUrl = `https://api.github.com/repos/${FORK}/actions/runs/${id}`;
        const htmlUrl = `https://github.com/${FORK}/actions/runs/${id}`;
        if (api.failedWorkflowDispatches.has(workflowName))
          return json({ message: "fixture dispatch failure" }, 500);
        if (api.suppressedWorkflowDispatches.has(workflowName)) {
          return json({ workflow_run_id: id, run_url: runUrl, html_url: htmlUrl });
        }
        const run: WorkflowRun = {
          id,
          run_attempt: 1,
          path: `${path}@refs/heads/${ref}`,
          event: "workflow_dispatch",
          head_sha: headSha,
          head_branch: ref,
          display_title: `Fork stable candidate · ${String((body?.inputs as Record<string, unknown> | undefined)?.candidate_run ?? "")}`,
          status: "completed",
          conclusion: api.workflowConclusions[workflowName] ?? "success",
          created_at: `2026-12-10T12:${String(id % 60).padStart(2, "0")}:00Z`,
          html_url: htmlUrl,
        };
        api.workflowRuns[headSha] ??= [];
        api.workflowRuns[headSha].push(run);
        api.workflowJobs[`${id}:1`] =
          workflowName === "ci"
            ? [
                {
                  id: id * 10,
                  name: "Manual request · Build (Linux)",
                  status: "completed",
                  conclusion: "success",
                  steps: [{ name: "Build the app", status: "completed", conclusion: "success" }],
                },
              ]
            : [];
        if (api.dispatchReceipt) return json(api.dispatchReceipt(workflowName, id));
        return json({ workflow_run_id: id, run_url: runUrl, html_url: htmlUrl });
      }
      const actionJobsMatch = new RegExp(
        `^/repos/${FORK}/actions/runs/(\\d+)/attempts/(\\d+)/jobs$`,
      ).exec(url.pathname);
      if (actionJobsMatch && method === "GET") {
        const id = Number(actionJobsMatch[1]);
        const attempt = Number(actionJobsMatch[2]);
        const publisherJobs = api.publisherJobs[`${id}:${attempt}`];
        const jobs = publisherJobs ?? api.workflowJobs[`${id}:${attempt}`] ?? [];
        json({ jobs });
        if (publisherJobs && api.afterPublisherJobsRead) {
          const afterRead = api.afterPublisherJobsRead;
          queueMicrotask(() => {
            void afterRead(id, attempt);
          });
        }
        if (api.afterJobsRead && !publisherJobs && api.workflowJobs[`${id}:${attempt}`]) {
          const afterRead = api.afterJobsRead;
          api.afterJobsRead = undefined;
          queueMicrotask(() => {
            void afterRead(id, attempt);
          });
        }
        return;
      }
      const latestJobsMatch = new RegExp(`^/repos/${FORK}/actions/runs/(\\d+)/jobs$`).exec(
        url.pathname,
      );
      if (latestJobsMatch && method === "GET") {
        const id = Number(latestJobsMatch[1]);
        const run = Object.values(api.workflowRuns)
          .flat()
          .find((candidate) => candidate.id === id);
        return json({ jobs: api.workflowJobs[`${id}:${run?.run_attempt ?? 1}`] ?? [] });
      }
      const actionRunMatch = new RegExp(`^/repos/${FORK}/actions/runs/(\\d+)$`).exec(url.pathname);
      if (actionRunMatch && method === "GET") {
        const id = Number(actionRunMatch[1]);
        const run = Object.values(api.workflowRuns)
          .flat()
          .find((candidate) => candidate.id === id);
        if (!run) return json({ message: "Not Found" }, 404);
        json(run);
        if (api.afterWorkflowRunRead) {
          const afterRead = api.afterWorkflowRunRead;
          queueMicrotask(() => {
            void afterRead(run);
          });
        }
        return;
      }
      const checkRunListMatch = new RegExp(
        `^/repos/${FORK}/commits/([0-9a-f]{40})/check-runs$`,
      ).exec(url.pathname);
      const checkSha = checkRunListMatch?.[1];
      if (checkSha && method === "GET") {
        return json({
          total_count: api.checkRuns[checkSha]?.length ?? 0,
          check_runs: api.checkRuns[checkSha] ?? [],
        });
      }
      const checkResponse = (check: CheckRun, status = 200) => {
        // GitHub persists at most 255 characters, even on a successful write.
        if (method !== "GET") check.external_id = check.external_id?.slice(0, 255);
        const response = structuredClone(check);
        api.onCheckResponse?.(method, response);
        return json(response, status);
      };
      if (url.pathname === `/repos/${FORK}/check-runs` && method === "POST") {
        if (api.failCandidateCheckPost)
          return json({ message: "fixture candidate check POST failure" }, 500);
        const check = {
          ...(body as unknown as CheckRun),
          id: api.nextCheckRunId++,
          app: { slug: "github-actions" },
        };
        const runs = api.checkRuns[check.head_sha] ?? [];
        api.checkRuns[check.head_sha] = runs;
        runs.push(check);
        return checkResponse(check, 201);
      }
      const checkRunMatch = new RegExp(`^/repos/${FORK}/check-runs/(\\d+)$`).exec(url.pathname);
      if (checkRunMatch) {
        const id = Number(checkRunMatch[1]);
        const check = Object.values(api.checkRuns)
          .flat()
          .find((item) => item.id === id);
        if (!check) return json({ message: "Not Found" }, 404);
        if (method === "GET") return checkResponse(check);
        if (method === "PATCH") {
          Object.assign(check, body);
          return checkResponse(check);
        }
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
  const runWithEnv = async (overrides: NodeJS.ProcessEnv, ...args: string[]) => {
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
    const isPublish = ["--publish", "--publish-pinned", "--publish-general"].includes(
      args[0] ?? "",
    );
    const runId = Number(env.GITHUB_RUN_ID);
    const attempt = Number(env.GITHUB_RUN_ATTEMPT ?? 1);
    const publisherJobName =
      env.GITHUB_EVENT_NAME === "schedule"
        ? PUBLISH_JOB_NAME
        : PUBLISH_JOB_NAME.replace("Daily", "Manual request");
    const publisherRun: WorkflowRun | undefined =
      isPublish && Number.isSafeInteger(runId) && runId > 0
        ? {
            id: runId,
            run_attempt: attempt,
            path: ".github/workflows/fork-stable-sync.yml@refs/heads/main",
            event: env.GITHUB_EVENT_NAME ?? "schedule",
            head_sha: env.GITHUB_SHA ?? git(forkWork, "rev-parse", "HEAD"),
            head_branch: "main",
            display_title: PUBLISH_RUN_TITLE,
            status: "in_progress",
            conclusion: null,
            run_started_at: `2026-12-10T12:${String(runId % 60).padStart(2, "0")}:00Z`,
            created_at: `2026-12-10T12:${String(runId % 60).padStart(2, "0")}:00Z`,
            html_url: `https://github.com/${FORK}/actions/runs/${runId}`,
          }
        : undefined;
    if (publisherRun) {
      api.publisherRuns = api.publisherRuns.filter((run) => run.id !== runId);
      api.publisherRuns.push(publisherRun);
      api.publisherJobs[`${runId}:${attempt}`] = [
        {
          id: runId * 10,
          name: publisherJobName,
          status: "in_progress",
          conclusion: null,
          steps: [],
        },
      ];
    }
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>(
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
    if (publisherRun) {
      const conclusion = result.status === 0 ? "success" : "failure";
      publisherRun.status = "completed";
      publisherRun.conclusion = conclusion;
      api.publisherJobs[`${runId}:${attempt}`] = [
        { id: runId * 10, name: publisherJobName, status: "completed", conclusion, steps: [] },
      ];
    }
    return result;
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

export function gitPushFault(
  fixture: SyncFixture,
  mode:
    | "after-success"
    | "land-before-attempt"
    | "move-stable-before-attempt"
    | "reject-workflow-file"
    | "move-tag-after-success",
): { env: NodeJS.ProcessEnv; logPath: string } {
  const bin = join(fixture.root, "git-shim-bin");
  mkdirSync(bin, { recursive: true });
  const realGit = execFileSync("which", ["git"], { encoding: "utf8", env: cleanGitEnv() }).trim();
  const logPath = join(fixture.root, "git-push-attempts.log");
  const shim = join(bin, "git");
  writeFileSync(
    shim,
    `#!/bin/sh
if [ "$1" = "push" ]; then
  printf '%s\\n' "$*" >> "$FORK_SYNC_TEST_PUSH_LOG"
  if [ "$FORK_SYNC_TEST_GIT_PUSH_MODE" = "reject-workflow-file" ]; then
    printf '%s\\n' 'remote: workflow file push requires Workflows permission' >&2
    exit 128
  fi
  if [ "$FORK_SYNC_TEST_GIT_PUSH_MODE" = "land-before-attempt" ]; then
    refspec="$5"
    candidate_sha="\${refspec%%:*}"
    ${JSON.stringify(realGit)} --git-dir="$FORK_SYNC_TEST_FORK_BARE" update-ref refs/heads/stable "$candidate_sha"
  fi
  if [ "$FORK_SYNC_TEST_GIT_PUSH_MODE" = "move-stable-before-attempt" ]; then
    ${JSON.stringify(realGit)} --git-dir="$FORK_SYNC_TEST_FORK_BARE" update-ref refs/heads/stable "$FORK_SYNC_TEST_STABLE_SHA"
  fi
fi
${JSON.stringify(realGit)} "$@"
status=$?
if [ "$1" = "push" ] && [ "$status" -eq 0 ] && [ "$FORK_SYNC_TEST_GIT_PUSH_MODE" = "after-success" ]; then exit 1; fi
if [ "$1" = "push" ] && [ "$status" -eq 0 ] && [ "$FORK_SYNC_TEST_GIT_PUSH_MODE" = "move-tag-after-success" ]; then
  ${JSON.stringify(realGit)} --git-dir="$FORK_SYNC_TEST_UPSTREAM_BARE" update-ref "refs/tags/$FORK_SYNC_TEST_TAG" "$FORK_SYNC_TEST_TAG_SHA"
fi
exit "$status"
`,
  );
  chmodSync(shim, 0o755);
  return {
    env: {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      FORK_SYNC_TEST_GIT_PUSH_MODE: mode,
      FORK_SYNC_TEST_FORK_BARE: fixture.forkBare,
      FORK_SYNC_TEST_PUSH_LOG: logPath,
    },
    logPath,
  };
}

export function passingChecks(sha: string, names: readonly string[]): CheckRun[] {
  return names.map((name) => ({
    name,
    head_sha: sha,
    status: "completed",
    conclusion: "success",
    started_at: "2026-12-10T12:00:00Z",
    app: { slug: "github-actions" },
  }));
}

export function buildJob(id: number, stepConclusion: string): WorkflowJob {
  return {
    id,
    name: "Manual request · Build (Linux)",
    status: "completed",
    conclusion: "success",
    steps: [{ name: "Build the app", status: "completed", conclusion: stepConclusion }],
  };
}

export async function publish(fixture: SyncFixture, runId = "1200", attempt = "1") {
  const result = await fixture.runWithEnv(
    {
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_RUN_ID: runId,
      GITHUB_RUN_ATTEMPT: attempt,
      GITHUB_SERVER_URL: "https://github.com",
      FORK_STABLE_SYNC_PUBLISH: "true",
    },
    "--publish-general",
  );
  expect(result.status, result.stderr).toBe(0);
  const published = JSON.parse(result.stdout.trim()) as {
    outcome: string;
    pull_number: number;
    candidate_sha: string;
    base_sha: string;
    tag_sha: string;
    branch: string;
    candidate_check_id: number;
  };
  const output = {
    ...published,
    validation_run_id: Number(runId),
    validation_attempt: Number(attempt),
  };
  const pull = fixture.api.pulls.find((item) => item.number === output.pull_number);
  if (!pull) throw new Error("The fixture did not record the candidate pull request.");
  return { output, pull };
}

export async function dispatchCandidateChecks(
  fixture: SyncFixture,
  output: {
    pull_number: number;
    candidate_sha: string;
    base_sha: string;
    branch: string;
    validation_run_id?: number;
    validation_attempt?: number;
  },
  runId = String(output.validation_run_id ?? 1200),
  attempt = String(output.validation_attempt ?? 1),
) {
  const result = await fixture.runWithEnv(
    {
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_RUN_ID: runId,
      GITHUB_RUN_ATTEMPT: attempt,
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
    ci_run_id: number;
    journeys_run_id: number;
    ci_run_key: string;
    journeys_run_key: string;
  };
}

export async function recordCandidateCheck(
  fixture: SyncFixture,
  output: {
    pull_number: number;
    candidate_sha: string;
    base_sha: string;
    branch: string;
    candidate_check_id: number;
    validation_run_id: number;
    validation_attempt: number;
  },
  runs: {
    ci_run_id: number;
    journeys_run_id: number;
    ci_run_key: string;
    journeys_run_key: string;
  },
  workflowEnv?: NodeJS.ProcessEnv,
) {
  return fixture.runWithEnv(
    {
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_RUN_ID: String(output.validation_run_id),
      GITHUB_RUN_ATTEMPT: String(output.validation_attempt),
      GITHUB_SERVER_URL: "https://github.com",
      FORK_STABLE_SYNC_PUBLISH: "true",
      ...workflowEnv,
    },
    "--record-candidate-check",
    String(output.pull_number),
    output.candidate_sha,
    output.base_sha,
    output.branch,
    String(runs.ci_run_id),
    String(runs.journeys_run_id),
    runs.ci_run_key,
    runs.journeys_run_key,
    String(output.candidate_check_id),
  );
}

export async function recordCandidateDispatchFailure(
  fixture: SyncFixture,
  output: {
    pull_number: number;
    candidate_sha: string;
    base_sha: string;
    branch: string;
    candidate_check_id: number;
  },
  runId = "1200",
) {
  return fixture.runWithEnv(
    {
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_RUN_ID: runId,
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_SERVER_URL: "https://github.com",
    },
    "--record-candidate-dispatch-failure",
    String(output.pull_number),
    output.candidate_sha,
    output.base_sha,
    output.branch,
    String(output.candidate_check_id),
  );
}

export function createPullMergeRef(fixture: SyncFixture, pull: CandidatePull): string {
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

export function moveCandidateHead(
  fixture: SyncFixture,
  pull: CandidatePull,
  priorSha: string,
): string {
  const work = join(fixture.root, `candidate-move-${pull.number}`);
  execFileSync("git", ["clone", "--quiet", fixture.forkBare, work], { env: cleanGitEnv() });
  git(work, "fetch", "origin", `+refs/heads/${pull.head.ref}:refs/remotes/origin/${pull.head.ref}`);
  git(work, "checkout", "--quiet", "-b", "candidate-move", `refs/remotes/origin/${pull.head.ref}`);
  writeFileSync(join(work, "src/head-moved.txt"), "candidate moved during checks\n");
  git(work, "add", "src/head-moved.txt");
  const tree = git(work, "write-tree");
  const movedSha = git(
    work,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit-tree",
    tree,
    "-p",
    fixture.baseSha,
    "-p",
    fixture.tagSha,
    "-m",
    `chore(fork-sync): merge upstream ${SELECTED_TAG}`,
    "-m",
    `Upstream stable tag: ${SELECTED_TAG}\nUpstream tag commit: ${fixture.tagSha}\nFork stable base: ${fixture.baseSha}`,
  );
  git(work, "push", "--force", "origin", `${movedSha}:refs/heads/${pull.head.ref}`);
  pull.head.sha = movedSha;
  pull.body = pull.body.replaceAll(priorSha, movedSha);
  return movedSha;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
