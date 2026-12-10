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
const API = process.env.GITHUB_API_URL ?? "https://api.github.com";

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

export async function findStableBaseline(releases, stableSha, resolveTagSha, isAncestor) {
  for (const release of selectStableReleases(releases)) {
    const tagSha = await resolveTagSha(release.tag_name);
    if (!/^[0-9a-f]{40}$/.test(tagSha)) throw new Error(`Upstream ${release.tag_name} did not resolve to a full commit SHA.`);
    if (await isAncestor(tagSha, stableSha)) return { tag: release.tag_name, tagSha };
  }
  throw new Error("Fork stable is not descended from a published upstream stable tag.");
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

export function validateSyncAncestry({ baseTag, selectedTag, baseInStable, baseInSelected, selectedInStable }) {
  if (!parseStableVersion(baseTag) || !parseStableVersion(selectedTag) || !baseInStable || !baseInSelected) {
    throw new Error("Published tag ancestry does not prove a common upstream stable baseline.");
  }
  if (compareStableVersions(selectedTag, baseTag) < 0) {
    throw new Error(`Selected ${selectedTag} regresses behind fork stable ${baseTag}.`);
  }
  return selectedInStable ? "already-integrated" : "candidate";
}

function git(args, cwd = process.cwd(), allowFailure = false) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

async function api(path) {
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const response = await fetch(`${API}${path}`, { headers });
  if (!response.ok) throw new Error(`GitHub GET ${path} returned HTTP ${response.status}.`);
  return response.status === 204 ? null : response.json();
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

function parseCandidateMarker(body) {
  const match = /<!-- fork-stable-sync tag=(v\d+\.\d+\.\d+) tag-sha=([0-9a-f]{40}) base-sha=([0-9a-f]{40}) candidate-sha=([0-9a-f]{40}) -->/.exec(body ?? "");
  return match && { tag: match[1], tagSha: match[2], baseSha: match[3], candidateSha: match[4] };
}

function parseCandidateCommitMessage(message) {
  const match = /(?:^|\n)Upstream stable tag: (v\d+\.\d+\.\d+)\r?\nUpstream tag commit: ([0-9a-f]{40})\r?\nFork stable base: ([0-9a-f]{40})(?:\r?\n|$)/.exec(message ?? "");
  return match && { tag: match[1], tagSha: match[2], baseSha: match[3] };
}

function isOwnedCandidatePull(pull) {
  return pull.user?.login === "github-actions[bot]" &&
    pull.head?.repo?.full_name?.toLowerCase() === FORK &&
    pull.head.ref.startsWith("fork-stable-sync/") && pull.base?.ref === TARGET;
}

function integratedTagPins(stableSha) {
  const messages = git(["log", "--format=%B", "--grep=Upstream stable tag:", stableSha]).stdout;
  return [...messages.matchAll(/Upstream stable tag: (v\d+\.\d+\.\d+)\r?\nUpstream tag commit: ([0-9a-f]{40})\r?\nFork stable base: ([0-9a-f]{40})/g)]
    .map((match) => ({ tag: match[1], tagSha: match[2], baseSha: match[3], source: "integrated" }));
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
    const marker = parseCandidateMarker(pull.body);
    const expectedBranch = marker && `fork-stable-sync/${marker.tag}-${marker.baseSha.slice(0, 12)}`;
    if (!marker || pull.head.ref !== expectedBranch || pull.head.sha !== marker.candidateSha) {
      throw new Error(`Bot-owned candidate PR #${pull.number} has incomplete or inconsistent provenance.`);
    }
    const commit = await api(`/repos/${FORK}/commits/${pull.head.sha}`);
    const recorded = parseCandidateCommitMessage(commit?.commit?.message);
    if (!recorded || recorded.tag !== marker.tag || recorded.tagSha !== marker.tagSha || recorded.baseSha !== marker.baseSha) {
      throw new Error(`Bot-owned candidate PR #${pull.number} does not match its immutable commit provenance.`);
    }
    pins.push({ tag: marker.tag, tagSha: marker.tagSha, baseSha: marker.baseSha, source: `PR #${pull.number}` });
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
  assertTagUnmoved(expectedSha, git(["rev-parse", `refs/tags/infinitary-upstream/${tag}^{commit}`]).stdout);
  assertTagUnmoved(expectedSha, peeledCommit(tag));
  return expectedSha;
}

function isAncestor(ancestor, descendant) {
  return git(["merge-base", "--is-ancestor", ancestor, descendant], process.cwd(), true).status === 0;
}

async function prepare() {
  if (process.env.GITHUB_REPOSITORY && process.env.GITHUB_REPOSITORY.toLowerCase() !== FORK) {
    throw new Error(`This workflow is scoped to ${FORK}.`);
  }
  const [allReleases, branch] = await Promise.all([
    releases(), api(`/repos/${FORK}/branches/${TARGET}`),
  ]);
  const release = selectStableRelease(allReleases);
  if (!release) throw new Error("No published bare vX.Y.Z upstream stable release was found.");
  const tag = release.tag_name;
  const tagSha = fetchAndVerifyTag(tag);

  const stableSha = branch.commit.sha;
  git(["fetch", "--no-tags", "origin", `+refs/heads/${TARGET}:refs/remotes/fork/${TARGET}`]);
  assertStableBaseUnmoved(stableSha, git(["rev-parse", `refs/remotes/fork/${TARGET}`]).stdout);
  const priorPins = [...integratedTagPins(stableSha), ...await previousCandidatePins()];
  for (const priorTag of new Set(priorPins.map((pin) => pin.tag))) {
    const priorSha = priorTag === tag ? tagSha : fetchAndVerifyTag(priorTag);
    assertTagPinUnchanged(priorTag, priorSha, priorPins);
  }
  assertTagPinUnchanged(tag, tagSha, priorPins);
  const baseline = await findStableBaseline(allReleases, stableSha, fetchAndVerifyTag, isAncestor);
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
    console.log(JSON.stringify({ outcome: "already-integrated", tag, tagSha, stableSha, dryRun: true }));
    return;
  }

  const branchName = `fork-stable-sync/${tag}-${stableSha.slice(0, 12)}`;
  const remoteCandidate = git(["ls-remote", "origin", `refs/heads/${branchName}`]).stdout;
  const worktree = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "fork-stable-sync-"));
  let worktreeAdded = false;
  try {
    const existingSha = remoteCandidate ? remoteCandidate.split("\t")[0] : null;
    if (existingSha) git(["fetch", "--no-tags", "origin", `+refs/heads/${branchName}:refs/remotes/fork/${branchName}`]);
    git(["worktree", "add", "--detach", worktree, stableSha]);
    worktreeAdded = true;
    const merge = git(["merge", "--no-ff", "--no-commit", tagSha], worktree, true);
    if (merge.status !== 0) {
      git(["merge", "--abort"], worktree, true);
      throw new Error(`Merge conflict while combining ${tag} with fork stable ${stableSha}; no candidate branch was published.`);
    }
    git(["-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit", "-m", `chore(fork-sync): merge upstream ${tag}`, "-m", `Upstream stable tag: ${tag}\nUpstream tag commit: ${tagSha}\nFork stable base: ${stableSha}`], worktree);
    let candidateSha = git(["rev-parse", "HEAD"], worktree).stdout;
    if (existingSha) {
      const existingParents = git(["show", "-s", "--format=%P", existingSha]).stdout;
      const expectedTree = git(["rev-parse", `${candidateSha}^{tree}`], worktree).stdout;
      const existingTree = git(["rev-parse", `${existingSha}^{tree}`]).stdout;
      const existingMessage = git(["log", "-1", "--format=%B", existingSha]).stdout;
      if (existingParents !== `${stableSha} ${tagSha}` || existingTree !== expectedTree ||
          !existingMessage.includes(`Upstream tag commit: ${tagSha}`)) {
        throw new Error(`Existing ${branchName} does not match the exact stable/tag merge; refusing to replace it.`);
      }
      candidateSha = existingSha;
    }
    if (!isAncestor(baseTagSha, candidateSha) || !isAncestor(tagSha, candidateSha) ||
        !isAncestor(stableSha, candidateSha)) throw new Error("Candidate lost its stable or upstream tag ancestry.");
    assertTagUnmoved(tagSha, peeledCommit(tag));
    const currentStable = (await api(`/repos/${FORK}/branches/${TARGET}`)).commit.sha;
    assertStableBaseUnmoved(stableSha, currentStable);
    const output = {
      outcome: "dry-run",
      published: "false",
      branch: branchName,
      candidate_sha: candidateSha,
      base_sha: stableSha,
      base_tag: baseTag,
      tag,
      tag_sha: tagSha,
    };
    console.log(JSON.stringify(output));
  } finally {
    if (worktreeAdded) git(["worktree", "remove", "--force", worktree], process.cwd(), true);
    rmSync(worktree, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const unknownArgs = process.argv.slice(2).filter((argument) => argument !== "--dry-run");
  if (unknownArgs.length) {
    console.error(`Unsupported argument: ${unknownArgs[0]}. This workflow supports read-only dry-runs only.`);
    process.exitCode = 2;
  } else {
    prepare().catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
  }
}
