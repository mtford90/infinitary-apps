import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { affected, named, requested } from "./affected-journeys.ts";
import { comparisonBase } from "./journey-base.ts";

/**
 * The commit status that holds a pushed task branch until the journeys its
 * chooser names pass at its version (docs/testing.md, "What a task branch
 * requests"; INF-10224's weekly audit, the captain's pick "Hold a change until
 * the journeys its chooser names pass"). The app reads commit statuses on a
 * branch's head, and a failed one keeps the change from green
 * (docs/forge.md, "Batches of your own").
 *
 *   node scripts/journey-status.ts branch --base <change base> [--pull <number>]
 *
 * ci.yml's code checks: when `affected-journeys.ts --request` lists journeys
 * and no earlier version's proof still holds ("A later version keeps a run's
 * proof"), write `hold=<how many>` and `head=<version>` to the step's
 * outputs, for ci.yml's last job to post the status failed once the branch
 * check's other jobs passed, and the `files`, `platforms`, `mac-once` and
 * `base` of the journeys request ci.yml's `journeys` job makes beside the
 * branch check; post success when an earlier proof holds, and nothing when it
 * lists none.
 *
 *   node scripts/journey-status.ts covers --files "<named>" --platforms <p> --base <request base>
 *
 * journeys.yml's chooser: write `proves=true` to the step's outputs when the
 * request's Linux files hold every journey the change's chooser lists from
 * `base`, so the run's last job posts success once every journey job passed.
 */

export const STATUS = "Journeys the change requests";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** The journeys the chooser lists that a request's Linux files leave out. */
export function uncovered(listed: readonly string[], ran: readonly string[]): string[] {
  const covered = new Set(ran);
  return listed.filter((file) => !covered.has(file));
}

/**
 * Whether a proof at an earlier version holds now: the proved list holds every
 * journey listed now, and the files that differ from the proved version reach
 * none of the proved journeys (docs/testing.md, "What a task branch requests").
 */
export function proofHolds(listed: readonly string[], proved: readonly string[], reachedSince: readonly string[]): boolean {
  const since = new Set(reachedSince);
  return uncovered(listed, proved).length === 0 && !proved.some((file) => since.has(file));
}

function git(args: string[], cwd = ROOT, env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env, maxBuffer: 256 * 1024 * 1024 });
}

function requestList(base: string, head: string, tree = false, root?: string): string[] {
  return [...requested(affected(base, head, { tree, root })).keys()].sort();
}

type Status = { context: string; state: string; description?: string | null; target_url?: string | null };
type Run = { id: number; head_sha: string; conclusion: string | null; html_url: string };
type Pull = {
  number: number;
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  base: { sha: string; ref: string };
};

function proofBase(status: Status | undefined): string | undefined {
  return status?.description?.match(/\(base ([\da-f]{40})\)$/)?.[1];
}

function api() {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) throw new Error("GITHUB_TOKEN and GITHUB_REPOSITORY name where the status goes");
  const url = `${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repo}`;
  const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const request = () =>
      fetch(`${url}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    // Every call reads or sets one status, so asking again changes nothing
    // twice. It asks again after a connection the server closed while the
    // proved version's chooser ran, and after a server error, which GitHub
    // answers on run lists several times a week, waiting 1, 4 and 9 seconds
    // as journeys.yml's github-script steps do.
    for (let attempt = 1; ; attempt++) {
      const response = await request().catch((error: unknown) => error);
      const failed = response instanceof Response ? response.status >= 500 : true;
      if (failed && attempt <= 3) {
        await new Promise((done) => setTimeout(done, attempt * attempt * 1000));
        continue;
      }
      if (!(response instanceof Response)) throw response;
      if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
      return response.json() as Promise<unknown>;
    }
  };
  return {
    token,
    status: async (sha: string) => {
      const read = (await call("GET", `/commits/${sha}/status?per_page=100`)) as { statuses?: Status[] };
      return read.statuses?.find((status) => status.context === STATUS);
    },
    post: (sha: string, state: "success", description: string, target?: string) =>
      call("POST", `/statuses/${sha}`, {
        state,
        context: STATUS,
        // GitHub refuses a description past 140 characters.
        description: description.slice(0, 140),
        ...(target ? { target_url: target } : {}),
      }),
    openPulls: async (head: string) => {
      const owner = repo.split("/")[0];
      const pulls = (await call("GET", `/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}`)) as Pull[];
      return pulls.filter((pull) => pull.head.repo?.full_name.toLowerCase() === repo.toLowerCase() && pull.head.ref === head);
    },
    // The plain list, filtered here: GitHub's search by result has answered no
    // run while the plain list held passing ones (INF-850).
    passingRequests: async (branch: string) => {
      const read = (await call(
        "GET",
        `/actions/workflows/journeys.yml/runs?branch=${encodeURIComponent(branch)}&event=workflow_dispatch&per_page=30`,
      )) as { workflow_runs?: Run[] };
      return (read.workflow_runs ?? []).filter((run) => run.conclusion === "success");
    },
  };
}

async function withVersion<T>(version: string, read: (dir: string) => T | Promise<T>): Promise<T> {
  // The historical chooser compares its absolute path with the entrypoint.
  const dir = realpathSync(mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "journey-version-")));
  try {
    git(["worktree", "add", "-q", "--detach", dir, version]);
    try {
      return await read(dir);
    } finally {
      git(["worktree", "remove", "--force", dir]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Read an earlier proof with the chooser that actually made its list. */
function listAt(version: string, base: string): Promise<string[]> {
  return withVersion(version, (dir) => {
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
    const out = execFileSync(
      process.execPath,
      [join(dir, "scripts/affected-journeys.ts"), "--request", "--base", base, "--head", "HEAD", "--json"],
      { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    return Object.keys(JSON.parse(out) as Record<string, unknown>).sort();
  });
}

/** Fetch a version the branch no longer holds, such as one from before a rebase; false when GitHub no longer serves it. */
function have(version: string, token: string): boolean {
  try {
    git(["cat-file", "-e", `${version}^{commit}`]);
    return true;
  } catch {
    const auth = Buffer.from(`x-access-token:${token}`).toString("base64");
    const server = process.env.GITHUB_SERVER_URL ?? "https://github.com";
    try {
      // The token rides this fetch alone, never the saved config, as the branch checkout's does.
      git(["fetch", "-q", "--no-tags", "origin", version], ROOT, {
        ...process.env,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `http.${server}/.extraheader`,
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${auth}`,
      });
      return true;
    } catch {
      return false;
    }
  }
}

async function branch(base: string, pullNumber?: string): Promise<void> {
  const head = git(["rev-parse", pullNumber ? "HEAD^2" : "HEAD"]).trim();
  const branchName = (pullNumber ? process.env.GITHUB_HEAD_REF : process.env.GITHUB_REF_NAME) ??
    git(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const scopedBase = pullNumber ? git(["merge-base", base, head]).trim() : undefined;
  if (pullNumber) {
    const pulls = await api().openPulls(branchName);
    const pull = pulls[0];
    if (!pull || pulls.length !== 1 || String(pull.number) !== pullNumber || pull.head.sha !== head ||
      pull.base.ref !== process.env.GITHUB_BASE_REF) {
      throw new Error("The journey status needs one open pull request for this branch and version; run the check again for the current target.");
    }
    console.log(`Reading the change against ${pull.base.ref} (comparison ${scopedBase}).`);
  }
  // The proof request runs the source branch, not the synthetic merge tree.
  // Use its specs and import graph even when the target has moved ahead.
  if (scopedBase) await withVersion(head, (root) => hold(scopedBase, head, branchName, scopedBase, root));
  else await hold(base, head, branchName);
}

async function hold(base: string, head: string, branchName: string, scopedBase?: string, root?: string): Promise<void> {
  const listed = requestList(base, head, false, root);
  if (listed.length === 0) {
    console.log("The change's chooser lists no journey to request.");
    if (scopedBase) {
      const github = api();
      if ((await github.status(head))?.state === "failure")
        await github.post(head, "success", `No journeys to request (base ${scopedBase})`);
    }
    return;
  }
  console.log(`The change's chooser lists ${listed.length} journeys to request:\n${listed.join("\n")}`);
  const github = api();
  const provedHere = async () => {
    const status = await github.status(head);
    return status?.state === "success" && (!scopedBase || proofBase(status) === scopedBase);
  };
  // A request that finished before this step already proved this version.
  if (await provedHere()) {
    console.log(`"${STATUS}" already reads success on ${head}.`);
    return;
  }
  try {
    const kept = await keptProof(github, branchName, head, listed, Boolean(scopedBase), root);
    if (kept) {
      console.log(`${kept.description} (${kept.link}).`);
      await github.post(head, "success", scopedBase ? `${kept.description} (base ${scopedBase})` : kept.description, kept.link);
      return;
    }
  } catch (error) {
    // An earlier proof that cannot be read is no proof: the change asks for its request again.
    console.log(`Could not read an earlier proof, so none holds: ${error instanceof Error ? error.message : String(error)}`);
  }
  // A covering request that passed while the earlier proof was weighed has
  // marked this version already, and holding it again would hide that.
  if (await provedHere()) {
    console.log(`"${STATUS}" turned success on ${head} meanwhile.`);
    return;
  }
  // ci.yml's last job posts the failure once every branch check job passed:
  // failed, not pending, so the check watch wakes a waiting crewmate (a
  // pending status holds the wake until its two-hour bound), and only then,
  // so the crewmate is woken once, when the request is due (INF-10364's
  // review, the captain's picks "Show the status red until the journeys
  // pass" and "Turn it red from a last job once checks pass").
  console.log(`No proof holds at ${head}: the check's last job holds it for ${listed.length} journeys once its other jobs pass.`);
  if (process.env.GITHUB_OUTPUT) {
    const outputs = [`hold=${listed.length}`, `head=${head}`];
    // A fork pull request requests its journeys by hand against its target,
    // so only a pushed branch names the request ci.yml's `journeys` job makes.
    if (scopedBase) outputs.push(`comparison=${scopedBase}`);
    else {
      // The request ci.yml's `journeys` job makes beside the branch check: an
      // edited journey also runs on the Mac, every test once (docs/testing.md,
      // "What a task branch requests").
      const edited = git(["diff", "--name-only", `${base}...${head}`]).split("\n");
      const mac = listed.some((file) => edited.includes(file));
      // The request's chooser reads the list from this same base, so a branch
      // built on a batch's or practice version is proved by the journeys listed
      // here, never by every journey that version's other changes reach.
      outputs.push(`files=${listed.join(" ")}`, `platforms=${mac ? "both" : "linux"}`, `mac-once=${mac}`, `base=${base}`);
    }
    appendFileSync(process.env.GITHUB_OUTPUT, `${outputs.join("\n")}\n`);
  }
}

/**
 * The newest earlier proof on the branch, when it still holds at `head`
 * ("A later version keeps a run's proof"); an older proved version differs
 * from this one by more, so only the newest is weighed.
 */
async function keptProof(
  github: ReturnType<typeof api>,
  branchName: string,
  head: string,
  listed: readonly string[],
  scoped: boolean,
  root?: string,
): Promise<{ description: string; link: string } | undefined> {
  for (const run of await github.passingRequests(branchName)) {
    if (run.head_sha === head) continue;
    const proof = await github.status(run.head_sha);
    if (proof?.state !== "success") continue;
    if (!have(run.head_sha, github.token)) {
      console.log(`The proved version ${run.head_sha} can no longer be fetched, so its proof cannot be read.`);
      return undefined;
    }
    const base = scoped ? proofBase(proof) : "origin/main";
    if (!base || (scoped && !have(base, github.token))) continue;
    const proved = await listAt(run.head_sha, base);
    // The files that differ from the proved version, read tree to tree, so a
    // rebase brings in only the target's newer files, never the change's own edits again.
    const since = requestList(run.head_sha, head, true, root);
    if (proofHolds(listed, proved, since))
      return {
        description: `${listed.length} journeys proved at ${run.head_sha.slice(0, 7)}; later files reach none of them`,
        link: proof.target_url ?? run.html_url,
      };
    console.log(
      `The proof at ${run.head_sha} does not hold: it proved ${proved.length} journeys, ${uncovered(listed, proved).length} listed now are not among them, and the files since reach ${since.filter((file) => proved.includes(file)).length} of them.`,
    );
    return undefined;
  }
  return undefined;
}

async function covers(files: string, platforms: string, base: string, forPull: boolean): Promise<void> {
  let comparison: string | undefined;
  let pull: Pull | undefined;
  if (forPull) {
    const head = git(["rev-parse", "HEAD"]).trim();
    const github = api();
    const pulls = await github.openPulls(process.env.GITHUB_REF_NAME ?? "");
    pull = pulls[0];
    if (!pull || pulls.length !== 1 || pull.head.sha !== head) {
      console.log("This run marks nothing: it needs one open pull request for this branch and version.");
      return;
    }
    if (!have(pull.base.sha, github.token)) throw new Error(`Cannot read the base of pull request ${pull.number}.`);
    comparison = git(["merge-base", pull.base.sha, head]).trim();
    const comparisonRef = comparisonBase(base, (ref) => {
      try {
        git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
        return true;
      } catch {
        return false;
      }
    });
    if (git(["merge-base", "--", comparisonRef, head]).trim() !== comparison) {
      console.log(`This run marks nothing: request the journeys with base ${pull.base.ref}.`);
      return;
    }
  }
  const listed = requestList(comparison ?? base, "HEAD");
  // A request naming only the Mac runs no journey on Linux, so it covers none.
  const ran = platforms === "mac" ? [] : [...named(files).keys()];
  const missing = uncovered(listed, ran);
  const proves = listed.length > 0 && missing.length === 0;
  if (listed.length === 0) console.log("The change's chooser lists no journey, so this run marks nothing.");
  else if (proves) console.log(`This request holds all ${listed.length} journeys the change's chooser lists.`);
  else console.log(`This request leaves out ${missing.length} of the ${listed.length} journeys the change's chooser lists:\n${missing.join("\n")}`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `proves=${proves}\njourneys=${listed.length}\n${pull ? `comparison=${comparison}\npull=${pull.number}\npull-base=${pull.base.ref}\n` : ""}`);
}

async function main(): Promise<void> {
  const [mode, ...args] = process.argv.slice(2);
  const option = (flag: string) => {
    const at = args.indexOf(flag);
    return at < 0 ? undefined : args[at + 1];
  };
  const value = (flag: string) => {
    const found = option(flag);
    if (found === undefined) throw new Error(`${mode} needs ${flag}`);
    return found;
  };
  if (mode === "branch") await branch(value("--base"), option("--pull"));
  else if (mode === "covers") await covers(value("--files"), value("--platforms"), value("--base"), args.includes("--for-pull"));
  else throw new Error("Name a mode: branch --base <ref>, or covers --files <named> --platforms <p> --base <ref>");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
