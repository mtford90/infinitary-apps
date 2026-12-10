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
import { loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

const UPSTREAM = "infinitary-labs/infinitary-apps";
const FORK = "mtford90/infinitary-apps";
const BASE_TAG = "v0.8.17";
const SELECTED_TAG = "v0.8.18";
const UPSTREAM_URL = `https://github.com/${UPSTREAM}.git`;
const SCRIPT = fileURLToPath(new URL("../scripts/fork-stable-sync.mjs", import.meta.url));
const servers: Server[] = [];

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GIT_AUTHOR_NAME;
  delete env.GIT_AUTHOR_EMAIL;
  delete env.GIT_COMMITTER_NAME;
  delete env.GIT_COMMITTER_EMAIL;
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
  const folder = target.slice(0, target.lastIndexOf("/"));
  mkdirSync(folder, { recursive: true });
  writeFileSync(target, contents);
  git(cwd, "add", path);
  git(cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false", "commit", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

type Release = { tag_name: string; draft: boolean; prerelease: boolean; published_at: string };
type CandidatePull = {
  number: number;
  user: { login: string };
  head: { repo: { full_name: string }; ref: string; sha: string };
  base: { ref: string };
  body: string;
};
type SyncFixture = {
  upstreamBare: string;
  upstreamWork: string;
  forkBare: string;
  forkWork: string;
  baseSha: string;
  tagSha: string;
  releases: Release[];
  api: {
    branchSha: string;
    branchReads: string[];
    pulls: CandidatePull[];
    commits: Record<string, string>;
    requests: { method: string; path: string }[];
  };
  run: (...args: string[]) => Promise<{ status: number | null; stdout: string; stderr: string }>;
};

async function createFixture(): Promise<SyncFixture> {
  const root = scratchDir("fork-stable-sync-");
  const upstreamWork = join(root, "upstream-work");
  const upstreamBare = join(root, "upstream.git");
  const forkBare = join(root, "fork.git");
  const forkWork = join(root, "fork-work");
  execFileSync("git", ["init", "--initial-branch=main", upstreamWork], { env: cleanGitEnv() });
  const baseSha = commit(upstreamWork, "chore: establish the upstream stable baseline", "package.json", '{"version":"0.1.30"}\n');
  git(upstreamWork, "tag", BASE_TAG, baseSha);
  const tagSha = commit(upstreamWork, "feat: update the upstream stable source", "src/upstream.txt", "upstream stable 0.8.18\n");
  git(upstreamWork, "tag", SELECTED_TAG, tagSha);
  execFileSync("git", ["init", "--bare", "--initial-branch=main", upstreamBare], { env: cleanGitEnv() });
  git(upstreamWork, "remote", "add", "upstream", upstreamBare);
  git(upstreamWork, "push", "upstream", "main", "--tags");
  execFileSync("git", ["clone", "--quiet", "--bare", upstreamBare, forkBare], { env: cleanGitEnv() });
  execFileSync("git", ["--git-dir", forkBare, "update-ref", "refs/heads/stable", baseSha], { env: cleanGitEnv() });
  execFileSync("git", ["clone", "--quiet", forkBare, forkWork], { env: cleanGitEnv() });

  const api = {
    branchSha: baseSha,
    branchReads: [] as string[],
    pulls: [] as CandidatePull[],
    commits: {} as Record<string, string>,
    requests: [] as { method: string; path: string }[],
  };
  const releases: Release[] = [
    { tag_name: SELECTED_TAG, draft: false, prerelease: false, published_at: "2026-12-09T00:00:00Z" },
    { tag_name: BASE_TAG, draft: false, prerelease: false, published_at: "2026-12-08T00:00:00Z" },
  ];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    api.requests.push({ method: request.method ?? "GET", path: `${url.pathname}${url.search}` });
    const json = (value: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (url.pathname === `/repos/${UPSTREAM}/releases`) return json(releases);
    if (url.pathname === `/repos/${FORK}/branches/stable`) return json({ commit: { sha: api.branchReads.shift() ?? api.branchSha } });
    if (url.pathname === `/repos/${FORK}/pulls`) return json(api.pulls);
    const commitPath = `/repos/${FORK}/commits/`;
    if (url.pathname.startsWith(commitPath)) {
      const message = api.commits[url.pathname.slice(commitPath.length)];
      if (message) return json({ commit: { message } });
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ message: "Not Found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address() as AddressInfo;
  const apiUrl = `http://127.0.0.1:${address.port}`;
  const run = (...args: string[]) => {
    const env = cleanGitEnv();
    env.GITHUB_REPOSITORY = FORK;
    env.GITHUB_API_URL = apiUrl;
    delete env.GITHUB_TOKEN;
    env.GIT_CONFIG_COUNT = "2";
    env.GIT_CONFIG_KEY_0 = `url.${pathToFileURL(upstreamBare).href}.insteadOf`;
    env.GIT_CONFIG_VALUE_0 = UPSTREAM_URL;
    env.GIT_CONFIG_KEY_1 = "commit.gpgsign";
    env.GIT_CONFIG_VALUE_1 = "false";
    return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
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
      child.stdout.on("data", (chunk: string) => { stdout += chunk; });
      child.stderr.on("data", (chunk: string) => { stderr += chunk; });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  };
  return {
    upstreamBare,
    upstreamWork,
    forkBare,
    forkWork,
    baseSha,
    tagSha,
    releases,
    api,
    run,
  };
}

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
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
    expect(selectStableReleases(releases).map((release) => release.tag_name)).toEqual(["v0.10.0", "v0.9.9"]);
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
    expect(() => assertTagPinUnchanged("v0.8.18", "b".repeat(40), [
      { tag: "v0.8.18", tagSha: "a".repeat(40), baseSha: "c".repeat(40), source: "PR #14" },
    ])).toThrow(/moved.*PR #14/);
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
        baseInSelected: true,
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

  it("finds the stable baseline by tag ancestry instead of the frozen package version", async () => {
    const fixture = await createFixture();
    const baseline = await findStableBaseline(
      fixture.releases,
      fixture.baseSha,
      async (tag) => tag === SELECTED_TAG ? fixture.tagSha : fixture.baseSha,
      async (ancestor, descendant) => spawnSync("git", ["-C", fixture.upstreamWork, "merge-base", "--is-ancestor", ancestor, descendant]).status === 0,
    );

    expect(baseline).toEqual({ tag: BASE_TAG, tagSha: fixture.baseSha });
  });

  it("rehearses a real candidate from fork stable without writing a branch, pull request, or dispatch", async () => {
    const fixture = await createFixture();
    const result = await fixture.run("--dry-run");

    expect(result.status, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout.trim()) as Record<string, string>;
    expect(output).toMatchObject({
      outcome: "dry-run",
      published: "false",
      base_sha: fixture.baseSha,
      base_tag: BASE_TAG,
      tag: SELECTED_TAG,
      tag_sha: fixture.tagSha,
    });
    const parents = git(fixture.forkWork, "show", "-s", "--format=%P", output.candidate_sha!);
    expect(parents).toBe(`${fixture.baseSha} ${fixture.tagSha}`);
    expect(git(fixture.forkWork, "show", "-s", "--format=%B", output.candidate_sha!)).toContain(
      `Upstream tag commit: ${fixture.tagSha}`,
    );
    expect(git(fixture.forkBare, "for-each-ref", "--format=%(refname)", "refs/heads/fork-stable-sync/")).toBe("");
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
    expect(fixture.api.requests.every((request) => request.method === "GET")).toBe(true);
    expect(fixture.api.requests.some((request) => request.path.startsWith("/repos/mtford90/infinitary-apps/pulls?"))).toBe(true);

    const refsBeforeRejectedWrite = git(fixture.forkBare, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/");
    const readsBeforeRejectedWrite = fixture.api.requests.length;
    const rejectedWrite = await fixture.run("--publish");
    expect(rejectedWrite.status).toBe(2);
    expect(rejectedWrite.stderr).toContain("read-only dry-runs only");
    expect(fixture.api.requests).toHaveLength(readsBeforeRejectedWrite);
    expect(git(fixture.forkBare, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/")).toBe(refsBeforeRejectedWrite);
  });

  it("refuses a stable-base move observed after the candidate was rehearsed", async () => {
    const fixture = await createFixture();
    fixture.api.branchReads = [fixture.baseSha, fixture.tagSha];

    const result = await fixture.run("--dry-run");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Fork stable moved during candidate preparation");
    expect(fixture.api.requests.every((request) => request.method === "GET")).toBe(true);
    expect(git(fixture.forkBare, "rev-parse", "refs/heads/stable")).toBe(fixture.baseSha);
  });

  it("refuses a tag moved after an earlier candidate on a different stable base", async () => {
    const fixture = await createFixture();
    const first = await fixture.run("--dry-run");
    expect(first.status, first.stderr).toBe(0);
    const candidate = JSON.parse(first.stdout.trim()) as { candidate_sha: string };
    fixture.api.commits[candidate.candidate_sha] = git(fixture.forkWork, "show", "-s", "--format=%B", candidate.candidate_sha);
    const oldBranch = `fork-stable-sync/${SELECTED_TAG}-${fixture.baseSha.slice(0, 12)}`;
    git(fixture.forkWork, "push", "origin", `${candidate.candidate_sha}:refs/heads/${oldBranch}`);
    fixture.api.pulls = [{
      number: 14,
      user: { login: "github-actions[bot]" },
      head: { repo: { full_name: FORK }, ref: oldBranch, sha: candidate.candidate_sha },
      base: { ref: "stable" },
      body: `<!-- fork-stable-sync tag=${SELECTED_TAG} tag-sha=${fixture.tagSha} base-sha=${fixture.baseSha} candidate-sha=${candidate.candidate_sha} -->`,
    }];

    const movedTag = commit(fixture.upstreamWork, "chore: replace a published version tag", "src/tag-move.txt", "moved\n");
    git(fixture.upstreamWork, "tag", "-f", SELECTED_TAG, movedTag);
    git(fixture.upstreamWork, "push", "--force", "upstream", `refs/tags/${SELECTED_TAG}`);
    const stableWork = join(scratchDir("fork-stable-sync-base-"), "working");
    execFileSync("git", ["clone", "--quiet", fixture.forkBare, stableWork], { env: cleanGitEnv() });
    git(stableWork, "checkout", "-b", "stable-advance", "origin/stable");
    const advancedBase = commit(stableWork, "chore: advance fork stable independently", "src/fork-stable.txt", "independent change\n");
    git(stableWork, "push", "origin", `${advancedBase}:refs/heads/stable`);
    fixture.api.branchSha = advancedBase;

    const before = git(fixture.forkBare, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/");
    const retry = await fixture.run("--dry-run");
    expect(retry.status).not.toBe(0);
    expect(retry.stderr).toContain("moved");
    expect(git(fixture.forkBare, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/")).toBe(before);
  });

  it("rejects an edited candidate marker that disagrees with its immutable commit", async () => {
    const fixture = await createFixture();
    const first = await fixture.run("--dry-run");
    expect(first.status, first.stderr).toBe(0);
    const candidate = JSON.parse(first.stdout.trim()) as { candidate_sha: string };
    const branch = `fork-stable-sync/${SELECTED_TAG}-${fixture.baseSha.slice(0, 12)}`;
    git(fixture.forkWork, "push", "origin", `${candidate.candidate_sha}:refs/heads/${branch}`);
    fixture.api.commits[candidate.candidate_sha] = git(fixture.forkWork, "show", "-s", "--format=%B", candidate.candidate_sha);
    fixture.api.pulls = [{
      number: 15,
      user: { login: "github-actions[bot]" },
      head: { repo: { full_name: FORK }, ref: branch, sha: candidate.candidate_sha },
      base: { ref: "stable" },
      body: `<!-- fork-stable-sync tag=${SELECTED_TAG} tag-sha=${"f".repeat(40)} base-sha=${fixture.baseSha} candidate-sha=${candidate.candidate_sha} -->`,
    }];

    const before = git(fixture.forkBare, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/");
    const retry = await fixture.run("--dry-run");
    expect(retry.status).not.toBe(0);
    expect(retry.stderr).toContain("immutable commit provenance");
    expect(git(fixture.forkBare, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/")).toBe(before);
  });

  it("keeps the scheduled workflow on fork main with read-only permissions and no publication job", () => {
    type Workflow = {
      on: Record<string, unknown>;
      permissions: Record<string, string>;
      jobs: Record<string, {
        if?: string;
        permissions?: Record<string, string>;
        steps?: Array<{ run?: string; with?: Record<string, unknown> }>;
      }>;
    };
    const workflow = loadYamlFile(".github/workflows/fork-stable-sync.yml") as Workflow;
    const prepare = workflow.jobs.prepare;

    expect(workflow.on.schedule).toEqual([{ cron: "17 3 * * *" }]);
    expect(workflow.on.workflow_dispatch).toBeNull();
    expect(workflow.on).not.toHaveProperty("push");
    expect(workflow.on).not.toHaveProperty("pull_request");
    expect(Object.keys(workflow.jobs)).toEqual(["prepare"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(prepare.if).toContain("mtford90/infinitary-apps");
    expect(prepare.if).toContain("refs/heads/main");
    expect(prepare.permissions).toEqual({ contents: "read", "pull-requests": "read" });
    expect(prepare.steps?.[0]?.with?.ref).toBe("main");
    expect(prepare.steps?.at(-1)?.run).toBe("node scripts/fork-stable-sync.mjs --dry-run");
  });
});
