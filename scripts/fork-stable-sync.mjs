#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const UPSTREAM = "infinitary-labs/infinitary-apps";
const FORK = "mtford90/infinitary-apps";
const UPSTREAM_URL = `https://github.com/${UPSTREAM}.git`;
const TARGET = "stable";
const DEFAULT_BRANCH = "main";
const API = process.env.GITHUB_API_URL ?? "https://api.github.com";
const CANDIDATE_CHECK = "Fork stable sync · Candidate validation";
const CHECK_WORKFLOWS = {
  ci: { path: ".github/workflows/ci.yml", dispatch: "ci.yml" },
  journeys: { path: ".github/workflows/journeys.yml", dispatch: "journeys.yml" },
};
const CANDIDATE_JOURNEYS = "tests/e2e/secret-ask.spec.ts tests/e2e/secret-project.spec.ts tests/e2e/secrets-signed-removals.spec.ts";
const MAX_CHECK_WAIT_MS = 90 * 60 * 1000;
const CHECK_POLL_MS = 10_000;

export function parseStableVersion(tag) {
  if (typeof tag !== "string") return null;
  const match = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag);
  return match ? match.slice(1).map(BigInt) : null;
}

export function compareStableVersions(left, right) {
  const a = parseStableVersion(left);
  const b = parseStableVersion(right);
  if (!a || !b) throw new Error("Only bare vX.Y.Z stable tags can be compared.");
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

export function selectStableReleases(releases) {
  return releases
    .filter((release) => release.draft === false && release.prerelease === false &&
      typeof release.published_at === "string" && release.published_at.length > 0 &&
      parseStableVersion(release.tag_name))
    .sort((left, right) => compareStableVersions(right.tag_name, left.tag_name));
}

export function selectStableRelease(releases) {
  return selectStableReleases(releases)[0] ?? null;
}

export async function findStableBaseline(tags, stableSha, resolveTagSha, isAncestor) {
  const candidates = [...new Set(tags)]
    .filter(parseStableVersion)
    .sort((left, right) => compareStableVersions(right, left));
  for (const tag of candidates) {
    const tagSha = await resolveTagSha(tag);
    if (!/^[0-9a-f]{40}$/.test(tagSha)) throw new Error(`Upstream ${tag} did not resolve to a full commit SHA.`);
    if (await isAncestor(tagSha, stableSha)) return { tag, tagSha };
  }
  throw new Error("Fork stable is not descended from an upstream bare stable tag.");
}

export function assertTagPinUnchanged(tag, observedSha, priorPins) {
  const moved = priorPins.find((pin) => pin.tag === tag && pin.tagSha !== observedSha);
  if (moved) {
    throw new Error(`Upstream tag ${tag} moved from ${moved.tagSha} to ${observedSha} after it was recorded at ${moved.source}.`);
  }
}

export function assertTagUnmoved(expectedSha, observedSha) {
  if (!/^[0-9a-f]{40}$/.test(expectedSha) || observedSha !== expectedSha) {
    throw new Error("The upstream tag moved or did not resolve to a full commit SHA.");
  }
}

export function assertStableBaseUnmoved(expectedSha, observedSha) {
  if (!/^[0-9a-f]{40}$/.test(expectedSha) || observedSha !== expectedSha) {
    throw new Error("Fork stable moved during candidate preparation.");
  }
}

function assertCandidateHeadUnmoved(expectedSha, observedSha) {
  if (!/^[0-9a-f]{40}$/.test(expectedSha) || observedSha !== expectedSha) {
    throw new Error("Candidate branch changed after the manual merge request.");
  }
}

export function validateSyncAncestry({ baseTag, selectedTag, baseInStable, baseInSelected, selectedInStable }) {
  if (!parseStableVersion(baseTag) || !parseStableVersion(selectedTag) || !baseInStable) {
    throw new Error("Upstream bare-tag ancestry does not prove a common stable baseline.");
  }
  if (compareStableVersions(selectedTag, baseTag) < 0) {
    throw new Error(`Selected ${selectedTag} regresses behind fork stable ${baseTag}.`);
  }
  if (!baseInSelected) throw new Error("Upstream bare-tag ancestry does not prove a common stable baseline.");
  return selectedInStable ? "already-integrated" : "candidate";
}

function git(args, cwd = process.cwd(), allowFailure = false) {
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] });
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

async function api(path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`GitHub ${method} ${path} returned HTTP ${response.status}${text ? `: ${text}` : ""}.`);
  return text ? JSON.parse(text) : null;
}

async function releases() {
  const result = [];
  for (let page = 1; page <= 20; page += 1) {
    const current = await api(`/repos/${UPSTREAM}/releases?per_page=100&page=${page}`);
    if (!Array.isArray(current)) throw new Error("Upstream releases response was not a list.");
    result.push(...current);
    if (current.length < 100) return result;
  }
  throw new Error("Upstream release list exceeded 2,000 entries; refusing a partial selection.");
}

function upstreamStableTags() {
  const refs = git(["ls-remote", "--tags", "--refs", UPSTREAM_URL]).stdout;
  const tags = refs.split(/\r?\n/).flatMap((line) => {
    const ref = line.trim().split(/\s+/)[1] ?? "";
    const tag = ref.startsWith("refs/tags/") ? ref.slice("refs/tags/".length) : "";
    return parseStableVersion(tag) ? [tag] : [];
  });
  return [...new Set(tags)].sort((left, right) => compareStableVersions(right, left));
}

function fullSha(value, name) {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/.test(value)) throw new Error(`${name} must be a full lowercase Git commit SHA.`);
  return value;
}

function parseCandidateMarker(body) {
  const matches = [...String(body ?? "").matchAll(/<!-- fork-stable-sync tag=(v\d+\.\d+\.\d+) tag-sha=([0-9a-f]{40}) base-sha=([0-9a-f]{40}) candidate-sha=([0-9a-f]{40}) -->/g)];
  if (matches.length !== 1 || !parseStableVersion(matches[0][1])) return null;
  const match = matches[0];
  return { tag: match[1], tagSha: match[2], baseSha: match[3], candidateSha: match[4] };
}

function parseCandidateCommitMessage(message) {
  const matches = [...String(message ?? "").matchAll(/(?:^|\n)Upstream stable tag: (v\d+\.\d+\.\d+)\r?\nUpstream tag commit: ([0-9a-f]{40})\r?\nFork stable base: ([0-9a-f]{40})(?:\r?\n|$)/g)];
  if (matches.length !== 1 || !parseStableVersion(matches[0][1])) return null;
  const match = matches[0];
  return { tag: match[1], tagSha: match[2], baseSha: match[3] };
}

function parseCandidateProvenance(body, message, candidateSha) {
  const marker = body === undefined ? null : parseCandidateMarker(body);
  const commit = message === undefined ? null : parseCandidateCommitMessage(message);
  if ((body !== undefined && !marker) || (message !== undefined && !commit)) return null;
  const provenance = marker ?? commit;
  if (!provenance || (marker && commit &&
      (marker.tag !== commit.tag || marker.tagSha !== commit.tagSha || marker.baseSha !== commit.baseSha)) ||
      (candidateSha !== undefined && !/^[0-9a-f]{40}$/.test(candidateSha)) ||
      (marker && candidateSha !== undefined && marker.candidateSha !== candidateSha)) return null;
  return { ...provenance, candidateSha: marker?.candidateSha ?? candidateSha };
}

function assertCandidateParents(provenance, parents, source) {
  const actual = Array.isArray(parents) ? parents.join(" ") : parents;
  if (actual !== `${provenance.baseSha} ${provenance.tagSha}`) {
    throw new Error(`${source} does not preserve the exact stable and upstream tag parents.`);
  }
}

function isOwnedCandidatePull(pull) {
  return pull.user?.login === "github-actions[bot]" &&
    pull.head?.repo?.full_name?.toLowerCase() === FORK &&
    pull.head.ref.startsWith("fork-stable-sync/") && pull.base?.ref === TARGET;
}

function integratedTagPins(stableSha) {
  const commits = git(["log", "--format=%H", "--grep=Upstream stable tag:", stableSha]).stdout.split("\n").filter(Boolean);
  return commits.map((commitSha) => {
    const message = git(["show", "-s", "--format=%B", commitSha]).stdout;
    const provenance = parseCandidateProvenance(undefined, message, commitSha);
    if (!provenance) throw new Error(`Integrated sync commit ${commitSha} has incomplete provenance.`);
    assertCandidateParents(provenance, git(["show", "-s", "--format=%P", commitSha]).stdout, `Integrated sync commit ${commitSha}`);
    return { ...provenance, source: "integrated" };
  });
}

async function listStablePulls(state) {
  const pulls = [];
  for (let page = 1; page <= 10; page += 1) {
    const current = await api(`/repos/${FORK}/pulls?state=${state}&base=${TARGET}&per_page=100&page=${page}`);
    if (!Array.isArray(current)) throw new Error("Fork pull request response was not a list.");
    pulls.push(...current);
    if (current.length < 100) return pulls;
  }
  throw new Error(`Fork has more than 1,000 ${state} stable PRs; refusing a partial candidate review.`);
}

async function previousCandidatePins() {
  const pulls = await listStablePulls("all");
  const pins = [];
  for (const pull of pulls.filter(isOwnedCandidatePull)) {
    const commit = await api(`/repos/${FORK}/commits/${pull.head.sha}`);
    const provenance = parseCandidateProvenance(pull.body, commit?.commit?.message, pull.head.sha);
    const expectedBranch = provenance && `fork-stable-sync/${provenance.tag}-${provenance.baseSha.slice(0, 12)}`;
    if (!provenance || pull.head.ref !== expectedBranch) {
      throw new Error(`Bot-owned candidate PR #${pull.number} has incomplete or inconsistent provenance.`);
    }
    const parents = Array.isArray(commit?.parents) ? commit.parents.map((parent) => parent?.sha) : [];
    assertCandidateParents(provenance, parents, `Bot-owned candidate PR #${pull.number}`);
    pins.push({ tag: provenance.tag, tagSha: provenance.tagSha, baseSha: provenance.baseSha, source: `PR #${pull.number}` });
  }
  return pins;
}

function peeledCommit(tag) {
  const lines = git(["ls-remote", "--tags", UPSTREAM_URL, `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).stdout.split("\n");
  const peeled = lines.find((line) => line.endsWith(`refs/tags/${tag}^{}`));
  const direct = lines.find((line) => line.endsWith(`refs/tags/${tag}`));
  const sha = (peeled ?? direct)?.split("\t")[0];
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Could not resolve the peeled commit for ${tag}.`);
  return sha;
}

function fetchAndVerifyTag(tag) {
  const expectedSha = peeledCommit(tag);
  git(["fetch", "--no-tags", "--force", UPSTREAM_URL, `+refs/tags/${tag}:refs/tags/infinitary-upstream/${tag}`]);
  const fetchedSha = git(["rev-parse", `refs/tags/infinitary-upstream/${tag}^{commit}`]).stdout;
  assertTagUnmoved(expectedSha, fetchedSha);
  assertTagUnmoved(expectedSha, peeledCommit(tag));
  return expectedSha;
}

function isAncestor(ancestor, descendant) {
  return git(["merge-base", "--is-ancestor", ancestor, descendant], process.cwd(), true).status === 0;
}

async function assertFinalRefs({ tagSha, tag, baseTag, baseTagSha, stableSha, priorPins = [] }) {
  const expected = new Map([[tag, tagSha], [baseTag, baseTagSha]]);
  for (const pin of priorPins) {
    const recorded = expected.get(pin.tag);
    if (recorded && recorded !== pin.tagSha) throw new Error(`Upstream tag ${pin.tag} has conflicting recorded pins.`);
    expected.set(pin.tag, pin.tagSha);
  }
  for (const [name, sha] of expected) assertTagUnmoved(sha, fetchAndVerifyTag(name));
  const branch = await api(`/repos/${FORK}/branches/${TARGET}`);
  assertStableBaseUnmoved(stableSha, branch?.commit?.sha);
}

function assertDefaultBranchContext() {
  if (process.env.GITHUB_REPOSITORY?.toLowerCase() !== FORK || process.env.GITHUB_REF !== `refs/heads/${DEFAULT_BRANCH}`) {
    throw new Error(`This workflow is limited to ${FORK} on its ${DEFAULT_BRANCH} branch.`);
  }
  if (process.env.GITHUB_SHA && git(["rev-parse", "HEAD"]).stdout !== process.env.GITHUB_SHA) {
    throw new Error("The checked-out commit does not match this workflow run's event SHA.");
  }
}

function assertCandidateWorkflowContext({ requirePublish = true } = {}) {
  assertDefaultBranchContext();
  if (!new Set(["schedule", "workflow_dispatch"]).has(process.env.GITHUB_EVENT_NAME ?? "") ||
      (requirePublish && process.env.FORK_STABLE_SYNC_PUBLISH !== "true")) {
    throw new Error("Candidate validation is limited to scheduled or manual runs on the fork default branch and enabled publication.");
  }
}

async function readCandidatePull(number) {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Candidate pull request number must be a positive integer.");
  const pull = await api(`/repos/${FORK}/pulls/${number}`);
  if (!isOwnedCandidatePull(pull) || pull.state !== "open" || pull.draft !== true) {
    throw new Error(`Pull request #${number} is not an open draft owned by the stable-tag sync bot.`);
  }
  const commit = await api(`/repos/${FORK}/commits/${pull.head.sha}`);
  const marker = parseCandidateProvenance(pull.body, commit?.commit?.message, pull.head.sha);
  const expectedBranch = marker && `fork-stable-sync/${marker.tag}-${marker.baseSha.slice(0, 12)}`;
  if (!marker || pull.head.ref !== expectedBranch) {
    throw new Error(`Pull request #${number} has incomplete or inconsistent candidate provenance.`);
  }
  const parents = Array.isArray(commit?.parents) ? commit.parents.map((parent) => parent?.sha) : [];
  assertCandidateParents(marker, parents, `Pull request #${number}`);
  return { pull, marker };
}

async function validateCandidate(number, expectedHeadSha, { checkMergeTree = true } = {}) {
  const expectedHead = fullSha(expectedHeadSha, "Candidate head SHA");
  const { pull, marker } = await readCandidatePull(number);
  if (pull.head.sha !== expectedHead) throw new Error("Candidate pull request head changed after the requested run.");
  if (pull.base.sha !== marker.baseSha) throw new Error("Candidate pull request base changed after preparation.");
  const localHead = git(["rev-parse", "HEAD"]).stdout;
  if (localHead !== expectedHead) {
    git(["fetch", "--no-tags", "origin", `+refs/heads/${pull.head.ref}:refs/remotes/fork/${pull.head.ref}`]);
    if (git(["rev-parse", `refs/remotes/fork/${pull.head.ref}`]).stdout !== expectedHead) {
      throw new Error("Candidate branch changed while validation was running.");
    }
  }
  const parents = git(["show", "-s", "--format=%P", expectedHead]).stdout;
  if (parents !== `${marker.baseSha} ${marker.tagSha}`) throw new Error("Candidate commit does not preserve its exact stable and tag parents.");
  if (!isAncestor(marker.baseSha, expectedHead) || !isAncestor(marker.tagSha, expectedHead)) {
    throw new Error("Candidate lost its stable or upstream tag ancestry.");
  }
  assertTagUnmoved(marker.tagSha, fetchAndVerifyTag(marker.tag));
  const branch = await api(`/repos/${FORK}/branches/${TARGET}`);
  assertStableBaseUnmoved(marker.baseSha, branch?.commit?.sha);
  if (checkMergeTree) assertPullMergeTree(pull, marker);
  return { pull, marker };
}

function candidateBody({ tag, tagSha, baseSha, candidateSha }) {
  const marker = `<!-- fork-stable-sync tag=${tag} tag-sha=${tagSha} base-sha=${baseSha} candidate-sha=${candidateSha} -->`;
  return [
    `## Upstream stable-tag candidate`,
    "",
    `Upstream release: ${tag} (\`${tagSha}\`)`,
    `Fork stable base: \`${baseSha}\``,
    `Candidate commit: \`${candidateSha}\``,
    "",
    "This draft is tested against the exact candidate commit. Use only the guarded manual workflow to complete it; do not mark it ready or use the ordinary merge button.",
    "",
    marker,
  ].join("\n");
}

async function publishCandidate({ branchName, tag, tagSha, baseTag, baseTagSha, stableSha, priorPins, candidateSha }) {
  const remote = git(["ls-remote", "origin", `refs/heads/${branchName}`]).stdout;
  const existingSha = remote ? remote.split("\t")[0] : null;
  if (existingSha) {
    git(["fetch", "--no-tags", "origin", `+refs/heads/${branchName}:refs/remotes/fork/${branchName}`]);
    const parents = git(["show", "-s", "--format=%P", existingSha]).stdout;
    const candidateTree = git(["rev-parse", `${candidateSha}^{tree}`]).stdout;
    const existingTree = git(["rev-parse", `${existingSha}^{tree}`]).stdout;
    const existingMessage = git(["show", "-s", "--format=%B", existingSha]).stdout;
    const provenance = parseCandidateProvenance(undefined, existingMessage, existingSha);
    if (!provenance || provenance.tag !== tag || provenance.tagSha !== tagSha ||
        provenance.baseSha !== stableSha || existingTree !== candidateTree) {
      throw new Error(`Existing ${branchName} does not match the exact stable/tag merge; refusing to replace it.`);
    }
    assertCandidateParents(provenance, parents, `Existing ${branchName}`);
    candidateSha = existingSha;
  } else {
    git(["push", "origin", `${candidateSha}:refs/heads/${branchName}`]);
  }

  await assertFinalRefs({ tag, tagSha, baseTag, baseTagSha, stableSha, priorPins });
  const pulls = await listStablePulls("all");
  const sameBranch = pulls.filter((pull) => pull.head?.ref === branchName && pull.base?.ref === TARGET);
  if (sameBranch.some((pull) => !isOwnedCandidatePull(pull))) {
    throw new Error(`A pull request for ${branchName} is not owned by this sync; refusing to edit it.`);
  }
  const open = sameBranch.find((pull) => pull.state === "open");
  if (open) {
    const message = git(["show", "-s", "--format=%B", candidateSha]).stdout;
    const provenance = parseCandidateProvenance(open.body, message, open.head.sha);
    if (!provenance || open.head.sha !== candidateSha || provenance.baseSha !== stableSha ||
        provenance.tagSha !== tagSha || provenance.tag !== tag) {
      throw new Error(`Existing pull request #${open.number} does not match the candidate; refusing to update it.`);
    }
    assertCandidateParents(provenance, git(["show", "-s", "--format=%P", candidateSha]).stdout, `Existing pull request #${open.number}`);
    return { pull: open, candidateSha, created: false };
  }
  if (sameBranch.some((pull) => pull.state !== "open" && !pull.merged)) {
    throw new Error(`A closed candidate pull request already uses ${branchName}; refusing to reopen it automatically.`);
  }

  const title = `chore(fork-sync): merge upstream ${tag}`;
  const pull = await api(`/repos/${FORK}/pulls`, {
    method: "POST",
    body: { title, head: branchName, base: TARGET, body: candidateBody({ tag, tagSha, baseSha: stableSha, candidateSha }), draft: true },
  });
  if (!pull || pull.head?.sha !== candidateSha || pull.base?.ref !== TARGET || pull.draft !== true || !isOwnedCandidatePull(pull)) {
    throw new Error("GitHub did not return the exact bot-owned draft candidate pull request.");
  }
  return { pull, candidateSha, created: true };
}

async function prepare({ publish = false } = {}) {
  assertDefaultBranchContext();
  if (publish && process.env.FORK_STABLE_SYNC_PUBLISH !== "true") {
    throw new Error("Candidate publication is disabled until FORK_STABLE_SYNC_PUBLISH is true.");
  }
  const [allReleases, branch] = await Promise.all([
    releases(), api(`/repos/${FORK}/branches/${TARGET}`),
  ]);
  const release = selectStableRelease(allReleases);
  if (!release) throw new Error("No published bare vX.Y.Z upstream stable release was found.");
  const stableTags = upstreamStableTags();
  const tag = release.tag_name;
  const tagSha = fetchAndVerifyTag(tag);
  const stableSha = fullSha(branch?.commit?.sha, "Fork stable SHA");
  git(["fetch", "--no-tags", "origin", `+refs/heads/${TARGET}:refs/remotes/fork/${TARGET}`]);
  assertStableBaseUnmoved(stableSha, git(["rev-parse", `refs/remotes/fork/${TARGET}`]).stdout);

  const priorPins = [...integratedTagPins(stableSha), ...await previousCandidatePins()];
  const pinsByTag = new Map();
  for (const pin of priorPins) {
    const current = pinsByTag.get(pin.tag) ?? [];
    current.push(pin);
    pinsByTag.set(pin.tag, current);
  }
  for (const [priorTag, pins] of pinsByTag) {
    const observed = priorTag === tag ? tagSha : fetchAndVerifyTag(priorTag);
    assertTagPinUnchanged(priorTag, observed, pins);
  }
  assertTagPinUnchanged(tag, tagSha, priorPins);

  const baseline = await findStableBaseline(stableTags, stableSha, fetchAndVerifyTag, isAncestor);
  const baseTag = baseline.tag;
  const baseTagSha = baseline.tagSha;
  const disposition = validateSyncAncestry({
    baseTag,
    selectedTag: tag,
    baseInStable: isAncestor(baseTagSha, stableSha),
    baseInSelected: isAncestor(baseTagSha, tagSha),
    selectedInStable: isAncestor(tagSha, stableSha),
  });
  if (disposition === "already-integrated") {
    await assertFinalRefs({ tag, tagSha, baseTag, baseTagSha, stableSha, priorPins });
    console.log(JSON.stringify({ outcome: "already-integrated", tag, tag_sha: tagSha, stable_sha: stableSha, published: false }));
    return;
  }

  const branchName = `fork-stable-sync/${tag}-${stableSha.slice(0, 12)}`;
  const worktree = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "fork-stable-sync-"));
  let worktreeAdded = false;
  try {
    git(["worktree", "add", "--detach", worktree, stableSha]);
    worktreeAdded = true;
    const merge = git(["merge", "--no-ff", "--no-commit", tagSha], worktree, true);
    if (merge.status !== 0) {
      git(["merge", "--abort"], worktree, true);
      throw new Error(`Merge conflict while combining ${tag} with fork stable ${stableSha}; no candidate pull request was published.`);
    }
    git(["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit", "-m", `chore(fork-sync): merge upstream ${tag}`, "-m", `Upstream stable tag: ${tag}\nUpstream tag commit: ${tagSha}\nFork stable base: ${stableSha}`], worktree);
    let candidateSha = git(["rev-parse", "HEAD"], worktree).stdout;
    if (!isAncestor(baseTagSha, candidateSha) || !isAncestor(tagSha, candidateSha) ||
        !isAncestor(stableSha, candidateSha)) throw new Error("Candidate lost its stable or upstream tag ancestry.");
    await assertFinalRefs({ tag, tagSha, baseTag, baseTagSha, stableSha, priorPins });

    if (!publish) {
      console.log(JSON.stringify({
        outcome: "dry-run",
        published: false,
        branch: branchName,
        candidate_sha: candidateSha,
        base_sha: stableSha,
        base_tag: baseTag,
        tag,
        tag_sha: tagSha,
      }));
      return;
    }

    const result = await publishCandidate({ branchName, tag, tagSha, baseTag, baseTagSha, stableSha, priorPins, candidateSha });
    await assertFinalRefs({ tag, tagSha, baseTag, baseTagSha, stableSha, priorPins });
    console.log(JSON.stringify({
      outcome: "candidate-pull-request",
      published: true,
      created: result.created,
      branch: branchName,
      pull_number: result.pull.number,
      pull_url: result.pull.html_url,
      candidate_sha: result.candidateSha,
      base_sha: stableSha,
      tag,
      tag_sha: tagSha,
    }));
  } finally {
    if (worktreeAdded) git(["worktree", "remove", "--force", worktree], process.cwd(), true);
    rmSync(worktree, { recursive: true, force: true });
  }
}

async function validatePullRequest(number, expectedHeadSha) {
  assertCandidateWorkflowContext();
  const validated = await validateCandidate(number, expectedHeadSha);
  console.log(JSON.stringify({
    outcome: "candidate-valid",
    pull_number: number,
    candidate_sha: validated.marker.candidateSha,
    base_sha: validated.marker.baseSha,
    tag: validated.marker.tag,
    tag_sha: validated.marker.tagSha,
  }));
}

function latestByDate(rows, field) {
  return rows.toSorted((left, right) => String(right[field] ?? "").localeCompare(String(left[field] ?? "")))[0];
}

function workflowRunKey(run) {
  const id = Number(run.id);
  const attempt = Number(run.run_attempt ?? 1);
  if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(attempt) || attempt < 1) {
    throw new Error("GitHub returned an invalid workflow run identity.");
  }
  return `${id}:${attempt}`;
}

function dispatchedRunId(response, workflow) {
  const value = response !== null && typeof response === "object" ? response.workflow_run_id : response;
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new Error(`GitHub did not return the exact ${workflow} workflow run ID for the dispatch.`);
  }
  return id;
}

function workflowPathMatches(path, expectedPath, branch) {
  if (typeof path !== "string") return false;
  const normalized = path.startsWith("/") ? path.slice(1) : path;
  const separator = normalized.indexOf("@");
  const file = separator < 0 ? normalized : normalized.slice(0, separator);
  const ref = separator < 0 ? null : normalized.slice(separator + 1);
  return file === expectedPath && (ref === null || ref === branch || ref === `refs/heads/${branch}`);
}

function candidateRunName(runKey) {
  return `Fork stable candidate · ${runKey}`;
}

function candidateRunKey(number, headSha, kind) {
  const runId = process.env.GITHUB_RUN_ID;
  const attempt = process.env.GITHUB_RUN_ATTEMPT;
  if (!/^\d+$/.test(runId ?? "") || !/^\d+$/.test(attempt ?? "")) throw new Error("Candidate dispatch run identity is missing.");
  return `fork-stable-sync-${number}-${headSha.slice(0, 12)}-${runId}-${attempt}-${kind}`;
}

async function dispatchCandidateChecks(number, headSha, baseSha, branchName) {
  assertCandidateWorkflowContext();
  const head = fullSha(headSha, "Candidate head SHA");
  const base = fullSha(baseSha, "Stable base SHA");
  const branch = String(branchName ?? "");
  const { pull, marker } = await validateCandidate(number, head, { checkMergeTree: false });
  if (pull.head.ref !== branch || pull.base.sha !== base || marker.baseSha !== base) {
    throw new Error("The candidate PR changed before its exact ref was dispatched for validation.");
  }
  const ciRunKey = candidateRunKey(number, head, "ci");
  const journeysRunKey = candidateRunKey(number, head, "journeys");
  const ciDispatch = await api(`/repos/${FORK}/actions/workflows/${CHECK_WORKFLOWS.ci.dispatch}/dispatches`, {
    method: "POST",
    body: { ref: branch, inputs: { candidate_run: ciRunKey }, return_run_details: true },
  });
  const journeysDispatch = await api(`/repos/${FORK}/actions/workflows/${CHECK_WORKFLOWS.journeys.dispatch}/dispatches`, {
    method: "POST",
    body: { ref: branch, inputs: { candidate_run: journeysRunKey, files: CANDIDATE_JOURNEYS, platforms: "both", base }, return_run_details: true },
  });
  console.log(JSON.stringify({
    outcome: "candidate-checks-dispatched",
    candidate_sha: head,
    pull_number: number,
    branch,
    ci_run_id: dispatchedRunId(ciDispatch, "ci.yml"),
    journeys_run_id: dispatchedRunId(journeysDispatch, "journeys.yml"),
    ci_run_key: ciRunKey,
    journeys_run_key: journeysRunKey,
  }));
}

function checkWaitMs() {
  const configured = Number(process.env.FORK_STABLE_SYNC_WAIT_TIMEOUT_MS);
  return Number.isSafeInteger(configured) && configured >= 0
    ? Math.min(configured, MAX_CHECK_WAIT_MS)
    : MAX_CHECK_WAIT_MS;
}

async function waitForWorkflowRun(runId, path, headSha, branch, runKey, deadline) {
  const id = Number(runId);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error(`GitHub returned an invalid ${path} dispatch run ID.`);
  let observed = "not started";
  while (true) {
    let run;
    try {
      run = await api(`/repos/${FORK}/actions/runs/${id}`);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("returned HTTP 404")) throw error;
    }
    if (run && (Number(run.id) !== id || !workflowPathMatches(run.path, path, branch) ||
        run.event !== "workflow_dispatch" || run.head_sha !== headSha || run.head_branch !== branch ||
        run.display_title !== candidateRunName(runKey))) {
      throw new Error(`The dispatched ${path} run does not identify the exact candidate head and ref.`);
    }
    const state = run ? `${workflowRunKey(run)} ${run.status} ${run.conclusion ?? ""}` : "not started";
    if (state !== observed) {
      console.log(`${path}: ${state}`);
      observed = state;
    }
    if (run?.status === "completed") return run;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for the dispatched ${path} workflow run on the exact candidate SHA.`);
    await new Promise((resolve) => setTimeout(resolve, CHECK_POLL_MS));
  }
}

function assertPullMergeTree(pull, marker) {
  const mergeRef = `refs/pull/${pull.number}/merge`;
  const remoteMerge = git(["ls-remote", "origin", mergeRef]).stdout.split("\t")[0];
  if (!remoteMerge || !/^[0-9a-f]{40}$/.test(remoteMerge)) throw new Error("GitHub has no current pull-request merge ref.");
  const localMergeRef = `refs/remotes/fork/pull/${pull.number}/merge`;
  git(["fetch", "--no-tags", "origin", `+${mergeRef}:${localMergeRef}`]);
  const mergeSha = git(["rev-parse", localMergeRef]).stdout;
  if (mergeSha !== remoteMerge) throw new Error("The pull-request merge ref changed while it was being verified.");
  if (git(["show", "-s", "--format=%P", mergeSha]).stdout !== `${marker.baseSha} ${marker.candidateSha}` ||
      git(["rev-parse", `${mergeSha}^{tree}`]).stdout !== git(["rev-parse", `${marker.candidateSha}^{tree}`]).stdout) {
    throw new Error("The pull-request merge ref does not contain the exact tested stable/tag tree.");
  }
  return mergeSha;
}

function parseCandidateRunPins(value, number, headSha) {
  let pins;
  try {
    pins = JSON.parse(value ?? "");
  } catch {
    throw new Error("The candidate result does not record its dispatched workflow runs.");
  }
  const identities = [];
  for (const kind of ["ci", "journeys"]) {
    const pin = pins?.[kind];
    if (!Number.isSafeInteger(pin?.id) || pin.id < 1 || !Number.isSafeInteger(pin?.attempt) || pin.attempt < 1 || typeof pin?.key !== "string") {
      throw new Error("The candidate result is missing an exact CI or journeys run identity.");
    }
    const match = /^fork-stable-sync-(\d+)-([0-9a-f]{12})-(\d+)-(\d+)-(ci|journeys)$/.exec(pin.key);
    if (!match || Number(match[1]) !== number || match[2] !== headSha.slice(0, 12) || match[5] !== kind) {
      throw new Error("The candidate result run key does not identify this pull request and candidate head.");
    }
    identities.push(match.slice(1, 5).join(":"));
  }
  if (identities[0] !== identities[1]) throw new Error("The CI and journeys runs were not dispatched by the same candidate attempt.");
  return pins;
}

async function assertWorkflowRunPassed(pin, expectedPath, headSha, branch) {
  const run = await api(`/repos/${FORK}/actions/runs/${pin.id}`);
  if (!run || workflowRunKey(run) !== `${pin.id}:${pin.attempt}` || !workflowPathMatches(run.path, expectedPath, branch) ||
      run.event !== "workflow_dispatch" || run.head_sha !== headSha || run.head_branch !== branch ||
      run.display_title !== candidateRunName(pin.key) || run.status !== "completed" || run.conclusion !== "success") {
    throw new Error(`The pinned ${expectedPath} workflow run did not pass on the exact candidate head and branch.`);
  }
  return run;
}

async function assertCandidateBuildPassed(runId, attempt) {
  if (!Number.isSafeInteger(runId) || runId < 1 || !Number.isSafeInteger(attempt) || attempt < 1) {
    throw new Error("The pinned candidate CI run has an invalid attempt identity.");
  }
  const response = await api(`/repos/${FORK}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`);
  const jobs = response?.jobs;
  const buildJob = Array.isArray(jobs) ? jobs.find((job) => job.name === "Manual request · Build (Linux)") : null;
  const buildStep = buildJob?.steps?.find((step) => step.name === "Build the app");
  if (!buildJob || buildJob.status !== "completed" || buildJob.conclusion !== "success" ||
      !buildStep || buildStep.status !== "completed" || buildStep.conclusion !== "success") {
    throw new Error("The pinned candidate CI run did not complete its Linux build job and Build the app step.");
  }
}

async function assertCandidateChecksPassed(pull, marker) {
  const candidateResponse = await api(`/repos/${FORK}/commits/${marker.candidateSha}/check-runs?per_page=100`);
  const candidateChecks = candidateResponse?.check_runs;
  if (!Array.isArray(candidateChecks)) throw new Error("GitHub did not return candidate check runs.");
  const candidateCheck = latestByDate(candidateChecks.filter((check) => check.name === CANDIDATE_CHECK &&
    check.head_sha === marker.candidateSha && check.app?.slug === "github-actions"), "started_at");
  if (!candidateCheck || candidateCheck.status !== "completed" || candidateCheck.conclusion !== "success") {
    throw new Error("The exact candidate head does not have a completed passing candidate-validation check.");
  }
  const pins = parseCandidateRunPins(candidateCheck.external_id, pull.number, marker.candidateSha);
  const mergeSha = assertPullMergeTree(pull, marker);
  if (git(["rev-parse", `${mergeSha}^{tree}`]).stdout !== git(["rev-parse", `${marker.candidateSha}^{tree}`]).stdout) {
    throw new Error("The current pull-request merge tree differs from the candidate that was validated.");
  }
  await Promise.all([
    assertWorkflowRunPassed(pins.ci, CHECK_WORKFLOWS.ci.path, marker.candidateSha, pull.head.ref),
    assertWorkflowRunPassed(pins.journeys, CHECK_WORKFLOWS.journeys.path, marker.candidateSha, pull.head.ref),
  ]);
  await assertCandidateBuildPassed(pins.ci.id, pins.ci.attempt);
  await Promise.all([
    assertWorkflowRunPassed(pins.ci, CHECK_WORKFLOWS.ci.path, marker.candidateSha, pull.head.ref),
    assertWorkflowRunPassed(pins.journeys, CHECK_WORKFLOWS.journeys.path, marker.candidateSha, pull.head.ref),
  ]);
}

async function mergeCandidate(number, expectedHeadSha, expectedBaseSha) {
  assertDefaultBranchContext();
  if (process.env.FORK_STABLE_SYNC_PUBLISH !== "true") {
    throw new Error("The guarded candidate merge route is disabled until FORK_STABLE_SYNC_PUBLISH is true.");
  }
  const expectedHead = fullSha(expectedHeadSha, "Expected candidate head SHA");
  const expectedBase = fullSha(expectedBaseSha, "Expected stable base SHA");
  const { pull, marker } = await readCandidatePull(number);
  if (pull.head.sha !== expectedHead || marker.candidateSha !== expectedHead) throw new Error("Candidate pull request head differs from the manually approved SHA.");
  if (pull.base.sha !== expectedBase || marker.baseSha !== expectedBase) throw new Error("Candidate pull request base differs from the manually approved stable SHA.");
  if (git(["rev-parse", "HEAD"]).stdout !== process.env.GITHUB_SHA) throw new Error("The merge workflow did not check out its event commit.");

  git(["fetch", "--no-tags", "origin", `+refs/heads/${pull.head.ref}:refs/remotes/fork/${pull.head.ref}`]);
  const fetchedHead = git(["rev-parse", `refs/remotes/fork/${pull.head.ref}`]).stdout;
  assertCandidateHeadUnmoved(expectedHead, fetchedHead);
  git(["fetch", "--no-tags", "origin", `+refs/heads/${TARGET}:refs/remotes/fork/${TARGET}`]);
  assertStableBaseUnmoved(expectedBase, git(["rev-parse", `refs/remotes/fork/${TARGET}`]).stdout);
  const parents = git(["show", "-s", "--format=%P", expectedHead]).stdout;
  if (parents !== `${expectedBase} ${marker.tagSha}`) throw new Error("Candidate commit does not preserve the tested stable and upstream-tag parents.");
  if (!isAncestor(expectedBase, expectedHead) || !isAncestor(marker.tagSha, expectedHead)) throw new Error("Candidate lost its stable or upstream-tag ancestry.");
  assertTagUnmoved(marker.tagSha, fetchAndVerifyTag(marker.tag));
  await assertCandidateChecksPassed(pull, marker);

  const checkedCandidate = await validateCandidate(number, expectedHead);
  if (checkedCandidate.marker.tag !== marker.tag || checkedCandidate.marker.tagSha !== marker.tagSha ||
      checkedCandidate.marker.baseSha !== marker.baseSha) {
    throw new Error("Candidate provenance changed while its exact checks were being rechecked.");
  }
  await assertCandidateChecksPassed(pull, marker);
  const finalCandidate = await validateCandidate(number, expectedHead);
  if (finalCandidate.marker.tag !== marker.tag || finalCandidate.marker.tagSha !== marker.tagSha ||
      finalCandidate.marker.baseSha !== marker.baseSha) {
    throw new Error("Candidate provenance changed while its final check result was being revalidated.");
  }
  const push = git(["push", "--porcelain", `--force-with-lease=refs/heads/${TARGET}:${expectedBase}`, "origin", `${expectedHead}:refs/heads/${TARGET}`], process.cwd(), true);
  let updateStatus;
  if (push.status === 0) {
    const updateLine = push.stdout.split(/\r?\n/).find((line) => line.includes(`:refs/heads/${TARGET}\t`));
    updateStatus = updateLine?.[0];
    if (updateStatus !== " " && updateStatus !== "=") {
      throw new Error("Git did not confirm the expected stable ref update or an already-landed candidate.");
    }
  } else {
    const currentStableSha = git(["ls-remote", "origin", `refs/heads/${TARGET}`]).stdout.split("\t")[0];
    if (currentStableSha !== expectedHead) {
      if (currentStableSha !== expectedBase) throw new Error("Fork stable moved before the guarded candidate update.");
      throw new Error(`git push failed: ${push.stderr || push.stdout}`);
    }
    updateStatus = "=";
  }
  const stableRefSha = git(["ls-remote", "origin", `refs/heads/${TARGET}`]).stdout.split("\t")[0];
  const stableBranch = await api(`/repos/${FORK}/branches/${TARGET}`);
  if (stableRefSha !== expectedHead || stableBranch?.commit?.sha !== expectedHead) {
    throw new Error("The stable ref did not remain at the exact candidate after the guarded update.");
  }
  assertTagUnmoved(marker.tagSha, fetchAndVerifyTag(marker.tag));
  if (!isAncestor(marker.tagSha, stableRefSha)) throw new Error("The landed stable ref lost its upstream tag ancestry.");
  const updated = updateStatus !== "=";
  console.log(JSON.stringify({
    outcome: updated ? "merged" : "already-landed",
    stable_update_performed: updated,
    pull_number: number,
    landed_stable_sha: stableRefSha,
    base_sha: expectedBase,
    tag: marker.tag,
    tag_sha: marker.tagSha,
    tag_ancestry_verified: true,
  }));
}

function assertCandidateRunKey(key, number, headSha, kind) {
  const match = new RegExp(`^fork-stable-sync-${number}-${headSha.slice(0, 12)}-\\d+-\\d+-${kind}$`).exec(key ?? "");
  if (!match) throw new Error(`The ${kind} workflow run key does not match this candidate attempt.`);
  return key;
}

async function postCandidateResultCheck({ head, externalId, conclusion, title, summary }) {
  const runId = process.env.GITHUB_RUN_ID;
  const runAttempt = process.env.GITHUB_RUN_ATTEMPT;
  if (!/^\d+$/.test(runId ?? "") || !/^\d+$/.test(runAttempt ?? "")) throw new Error("Candidate check run identity is missing.");
  const response = await api(`/repos/${FORK}/commits/${head}/check-runs?per_page=100`);
  if (!Array.isArray(response?.check_runs)) throw new Error("GitHub did not return candidate check runs before recording the result.");
  const prior = latestByDate(response.check_runs.filter((check) => check.name === CANDIDATE_CHECK), "started_at");
  const priorTime = Date.parse(prior?.started_at ?? "");
  const startedAt = new Date(Math.max(Date.now(), Number.isFinite(priorTime) ? priorTime + 1 : 0)).toISOString();
  const server = process.env.GITHUB_SERVER_URL ?? "https://github.com";
  await api(`/repos/${FORK}/check-runs`, {
    method: "POST",
    body: {
      name: CANDIDATE_CHECK,
      head_sha: head,
      external_id: externalId,
      status: "completed",
      conclusion,
      started_at: startedAt,
      completed_at: new Date().toISOString(),
      details_url: `${server}/${FORK}/actions/runs/${runId}`,
      output: { title, summary },
    },
  });
}

async function recordCandidateCheck(number, headSha, baseSha, branchName, ciRunIdValue, journeysRunIdValue, ciKeyValue, journeysKeyValue) {
  assertCandidateWorkflowContext({ requirePublish: false });
  const head = fullSha(headSha, "Candidate head SHA");
  const base = fullSha(baseSha, "Stable base SHA");
  const branch = String(branchName ?? "");
  const ciRunId = dispatchedRunId(ciRunIdValue, "ci.yml");
  const journeysRunId = dispatchedRunId(journeysRunIdValue, "journeys.yml");
  const ciRunKey = assertCandidateRunKey(ciKeyValue, number, head, "ci");
  const journeysRunKey = assertCandidateRunKey(journeysKeyValue, number, head, "journeys");
  const { pull, marker } = await readCandidatePull(number);
  if (pull.head.sha !== head || marker.candidateSha !== head || pull.base.sha !== base || marker.baseSha !== base || pull.head.ref !== branch) {
    throw new Error("The pull request head or stable base changed while its candidate checks ran.");
  }
  const deadline = Date.now() + checkWaitMs();
  const [ciResult, journeysResult] = await Promise.allSettled([
    waitForWorkflowRun(ciRunId, CHECK_WORKFLOWS.ci.path, head, branch, ciRunKey, deadline),
    waitForWorkflowRun(journeysRunId, CHECK_WORKFLOWS.journeys.path, head, branch, journeysRunKey, deadline),
  ]);
  const ciRun = ciResult.status === "fulfilled" ? ciResult.value : undefined;
  const journeysRun = journeysResult.status === "fulfilled" ? journeysResult.value : undefined;
  const errors = [ciResult, journeysResult]
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason instanceof Error ? result.reason.message : String(result.reason));
  let validationError;
  try {
    await validateCandidate(number, head);
  } catch (error) {
    validationError = error instanceof Error ? error.message : String(error);
    errors.push(validationError);
  }
  let buildPassed = false;
  if (ciRun?.status === "completed" && ciRun.conclusion === "success") {
    try {
      await assertCandidateBuildPassed(Number(ciRun.id), Number(ciRun.run_attempt ?? 1));
      buildPassed = true;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  let attemptsStillPinned = false;
  if (ciRun && journeysRun) {
    try {
      await Promise.all([
        assertWorkflowRunPassed({ id: ciRun.id, attempt: ciRun.run_attempt ?? 1, key: ciRunKey }, CHECK_WORKFLOWS.ci.path, head, branch),
        assertWorkflowRunPassed({ id: journeysRun.id, attempt: journeysRun.run_attempt ?? 1, key: journeysRunKey }, CHECK_WORKFLOWS.journeys.path, head, branch),
      ]);
      attemptsStillPinned = true;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  const checksPassed = ciRun?.status === "completed" && ciRun.conclusion === "success" &&
    journeysRun?.status === "completed" && journeysRun.conclusion === "success" && buildPassed && attemptsStillPinned && !validationError;
  const conclusion = checksPassed ? "success" : "failure";
  const runPins = {
    ci: ciRun ? { id: Number(ciRun.id), attempt: Number(ciRun.run_attempt ?? 1), key: ciRunKey } : null,
    journeys: journeysRun ? { id: Number(journeysRun.id), attempt: Number(journeysRun.run_attempt ?? 1), key: journeysRunKey } : null,
  };
  const runLink = (run) => run?.html_url ? `[run ${run.id}](${run.html_url})` : "no completed run found";
  const summary = [
    `Candidate CI: ${runLink(ciRun)}${ciRun ? ` (${ciRun.status}, ${ciRun.conclusion ?? "no conclusion"})` : ""}.`,
    `Selected journeys: ${runLink(journeysRun)}${journeysRun ? ` (${journeysRun.status}, ${journeysRun.conclusion ?? "no conclusion"})` : ""}.`,
    checksPassed ? "Both workflows and the Linux build completed successfully on the exact candidate SHA and branch; the current stable base, tag pin, ancestry, and PR merge tree were rechecked." : `This candidate cannot be merged. ${errors.join(" ")}`,
  ].join("\n\n");
  await postCandidateResultCheck({
    head,
    externalId: JSON.stringify(runPins),
    conclusion,
    title: conclusion === "success" ? "Candidate validation passed" : "Candidate validation did not pass",
    summary,
  });
  console.log(JSON.stringify({ outcome: "candidate-check-recorded", conclusion, candidate_sha: head, pull_number: number }));
}

async function recordCandidateDispatchFailure(number, headSha, baseSha, branchName) {
  assertCandidateWorkflowContext({ requirePublish: false });
  const head = fullSha(headSha, "Candidate head SHA");
  const base = fullSha(baseSha, "Stable base SHA");
  const branch = String(branchName ?? "");
  const runId = process.env.GITHUB_RUN_ID;
  const runAttempt = process.env.GITHUB_RUN_ATTEMPT;
  if (!/^\d+$/.test(runId ?? "") || !/^\d+$/.test(runAttempt ?? "")) throw new Error("Candidate dispatch run identity is missing.");
  const { pull, marker } = await readCandidatePull(number);
  if (pull.head.sha !== head || marker.candidateSha !== head || pull.base.sha !== base || marker.baseSha !== base || pull.head.ref !== branch) {
    throw new Error("The published candidate changed before its failed dispatch result could be recorded.");
  }
  await postCandidateResultCheck({
    head,
    externalId: JSON.stringify({ dispatch: { id: Number(runId), attempt: Number(runAttempt), state: "failed" } }),
    conclusion: "failure",
    title: "Candidate checks were not dispatched",
    summary: "This candidate cannot be merged. The publish attempt did not obtain exact run IDs for both required workflows, so this attempt has no accepted candidate checks.",
  });
  console.log(JSON.stringify({ outcome: "candidate-dispatch-failure-recorded", conclusion: "failure", candidate_sha: head, pull_number: number }));
}

function usage() {
  console.error("Usage: fork-stable-sync.mjs --dry-run | --publish | --validate-candidate PULL HEAD_SHA | --dispatch-candidate-checks PULL HEAD_SHA BASE_SHA BRANCH | --record-candidate-check PULL HEAD_SHA BASE_SHA BRANCH CI_RUN_ID JOURNEYS_RUN_ID CI_RUN_KEY JOURNEYS_RUN_KEY | --record-candidate-dispatch-failure PULL HEAD_SHA BASE_SHA BRANCH | --merge-candidate PULL HEAD_SHA BASE_SHA");
  process.exitCode = 2;
}

async function main(args) {
  if (args.length === 1 && args[0] === "--dry-run") return prepare();
  if (args.length === 1 && args[0] === "--publish") return prepare({ publish: true });
  if (args.length === 3 && args[0] === "--validate-candidate") {
    return validatePullRequest(Number(args[1]), args[2]);
  }
  if (args.length === 5 && args[0] === "--dispatch-candidate-checks") {
    return dispatchCandidateChecks(Number(args[1]), args[2], args[3], args[4]);
  }
  if (args.length === 9 && args[0] === "--record-candidate-check") {
    return recordCandidateCheck(Number(args[1]), args[2], args[3], args[4], args[5], args[6], args[7], args[8]);
  }
  if (args.length === 5 && args[0] === "--record-candidate-dispatch-failure") {
    return recordCandidateDispatchFailure(Number(args[1]), args[2], args[3], args[4]);
  }
  if (args.length === 4 && args[0] === "--merge-candidate") {
    return mergeCandidate(Number(args[1]), args[2], args[3]);
  }
  usage();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
