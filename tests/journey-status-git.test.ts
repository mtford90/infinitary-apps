import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STATUS } from "../scripts/journey-status.ts";
import { claimedPort } from "./helpers/claimedPort";
import { root } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

// INF-10364's review (finding f2, settled by docs/testing.md's "That holds
// across a repair and across bringing the branch up to date"): a proof at an
// earlier version survives a rebase onto main commits that reach none of the
// proved journeys, and is dropped by one that reaches a proved journey.

vi.setConfig({ testTimeout: 60_000 });

const SCRIPTS = [
  "affected-journeys.ts",
  "journey-base.ts",
  "journey-status.ts",
  "screen-journeys.ts",
  "window-messages.ts",
];
const JOURNEY = "tests/e2e/meter-reading.spec.ts";

type Posted = { sha: string; state: string; description: string; target_url?: string };

/** A GitHub that holds one passing journeys.yml request at `proved`, whose status reads success. */
function github(
  proved: string,
  pull?: {
    number: number;
    head: { sha: string; ref: string; repo: { full_name: string } };
    base: { sha: string; ref: string };
  },
) {
  const posted: Posted[] = [];
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const url = request.url ?? "";
      let answer: unknown = {};
      if (request.method === "POST")
        posted.push({ sha: url.split("/").pop() ?? "", ...JSON.parse(body) });
      else if (url.includes("/actions/workflows/journeys.yml/runs"))
        answer = {
          workflow_runs: [
            {
              id: 7,
              head_sha: proved,
              conclusion: "success",
              html_url: "https://github.test/runs/7",
            },
          ],
        };
      else if (url.startsWith("/repos/meter/app/pulls?")) answer = pull ? [pull] : [];
      else if (url.startsWith(`/repos/meter/app/commits/${proved}/status`))
        answer = {
          statuses: [
            { context: STATUS, state: "success", target_url: "https://github.test/runs/7" },
          ],
        };
      else answer = { statuses: [] };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(answer));
    });
  });
  return { server, posted };
}

let open: Server | undefined;
afterEach(() => {
  const server = open;
  open = undefined;
  if (server) return new Promise<void>((done) => server.close(() => done()));
});

/** A project with one journey reading one product module, its main and a branch that edits the journey. */
function project() {
  const dir = scratchDir("journey-status-");
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@test",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@test",
      },
    }).trim();
  const write = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    git("add", "-A");
    git("commit", "-q", "-m", Object.keys(files).join(" "));
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  for (const script of SCRIPTS) {
    mkdirSync(join(dir, "scripts"), { recursive: true });
    copyFileSync(join(root, "scripts", script), join(dir, "scripts", script));
  }
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  write({
    ".gitignore": "node_modules\n",
    "src/meter.ts": "export function reading(): number {\n  return 1;\n}\n",
    "docs/meter.md": "# Meter\n",
    [JOURNEY]: 'import { reading } from "../../src/meter";\n\ntest("reads", () => reading());\n',
  });
  git("checkout", "-q", "-b", "inf/meter");
  const proved = write({
    [JOURNEY]:
      'import { reading } from "../../src/meter";\n\ntest("reads the meter", () => reading());\n',
  });
  git("checkout", "-q", "main");
  return { dir, git, write, proved };
}

/** Rebase the branch onto main, then run the code checks' step on it as ci.yml does. */
async function stepAfterRebase(at: ReturnType<typeof project>) {
  at.git("update-ref", "refs/remotes/origin/main", "main");
  at.git("checkout", "-q", "inf/meter");
  at.git("rebase", "-q", "main");
  const head = at.git("rev-parse", "HEAD");
  const { server, posted } = github(at.proved);
  const port = await listen(server);
  return {
    head,
    posted,
    ...(await runStatus(at.dir, port, [
      "branch",
      "--base",
      at.git("merge-base", "origin/main", "HEAD"),
    ])),
  };
}

async function listen(server: Server): Promise<number> {
  const port = await claimedPort();
  open = server;
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", done);
  });
  return port;
}

async function runStatus(dir: string, port: number, args: string[]) {
  const scratch = scratchDir("journey-status-outputs-");
  const outputs = join(scratch, "outputs");
  writeFileSync(outputs, "");
  let stdout = "";
  let stderr = "";
  const code = await new Promise<number | null>((done, reject) => {
    const child = spawn(process.execPath, ["scripts/journey-status.ts", ...args], {
      cwd: dir,
      env: {
        ...process.env,
        GITHUB_TOKEN: "token",
        GITHUB_REPOSITORY: "meter/app",
        GITHUB_API_URL: `http://127.0.0.1:${port}`,
        GITHUB_REF_NAME: "inf/meter",
        GITHUB_HEAD_REF: "inf/meter",
        GITHUB_BASE_REF: "stable",
        GITHUB_OUTPUT: outputs,
        RUNNER_TEMP: scratch,
      },
    });
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", done);
  });
  return { code, stdout, stderr, outputs: readFileSync(outputs, "utf8") };
}

describe("an earlier journey proof across a rebase (scripts/journey-status.ts)", () => {
  it("keeps the proof after a rebase onto a main change that reaches no proved journey", async () => {
    const at = project();
    at.write({ "docs/meter.md": "# Meter\n\nHow to read it.\n" });
    const { head, code, posted, outputs } = await stepAfterRebase(at);
    expect(code).toBe(0);
    expect(head).not.toBe(at.proved);
    expect(outputs).toBe("");
    expect(posted).toEqual([
      {
        sha: head,
        state: "success",
        context: STATUS,
        description: `1 journeys proved at ${at.proved.slice(0, 7)}; later files reach none of them`,
        target_url: "https://github.test/runs/7",
      },
    ]);
  });

  it("drops the proof after a rebase onto a main change that reaches the proved journey", async () => {
    const at = project();
    at.write({ "src/meter.ts": "export function reading(): number {\n  return 2;\n}\n" });
    const { head, code, posted, outputs } = await stepAfterRebase(at);
    expect(code).toBe(0);
    // ci.yml's last job posts the failure from these, once the other jobs pass.
    expect(posted).toEqual([]);
    expect(outputs).toBe(`hold=1\nhead=${head}\n`);
  });
});

// INFI-58: a same-repository PR targets stable in a fork whose default is main.
it("holds the pull request for its change alone and accepts a request measured against that target", async () => {
  const at = project();
  at.git("update-ref", "refs/remotes/origin/main", "main");
  at.git("checkout", "-q", "-b", "stable");
  const stable = at.write({
    "tests/e2e/meter-history.spec.ts": 'test("opens the meter history", () => {});\n',
  });
  at.git("update-ref", "refs/remotes/origin/stable", stable);
  at.git("checkout", "-q", "inf/meter");
  at.git("rebase", "-q", "stable");
  const head = at.git("rev-parse", "HEAD");
  const pull = {
    number: 11,
    head: { sha: head, ref: "inf/meter", repo: { full_name: "meter/app" } },
    base: { sha: stable, ref: "stable" },
  };
  const { server } = github(at.proved, pull);
  const port = await listen(server);
  at.git("checkout", "--detach", "-q", stable);
  at.git("merge", "--no-ff", "--no-edit", "-q", head);

  const hold = await runStatus(at.dir, port, [
    "branch",
    "--base",
    "HEAD^1",
    "--pull",
    String(pull.number),
  ]);
  expect(hold.code, hold.stderr).toBe(0);
  expect(hold.outputs).toBe(`hold=1\nhead=${head}\ncomparison=${stable}\n`);
  expect(hold.stdout).toContain(`to request:\n${JOURNEY}\n`);

  at.git("checkout", "-q", "inf/meter");
  const covers = ["covers", "--files", JOURNEY, "--platforms", "linux", "--for-pull", "--base"];
  const wrong = await runStatus(at.dir, port, [...covers, "origin/main"]);
  expect(wrong.code, wrong.stderr).toBe(0);
  expect(wrong.outputs).toBe("");
  expect(wrong.stdout).toContain("request the journeys with base stable");

  const right = await runStatus(at.dir, port, [...covers, "stable"]);
  expect(right.code, right.stderr).toBe(0);
  expect(right.outputs).toBe(
    `proves=true\njourneys=1\ncomparison=${stable}\npull=11\npull-base=stable\n`,
  );
});
