#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const UPSTREAM = "infinitary-labs/infinitary-apps";
const FORK = "mtford90/infinitary-apps";
const UPSTREAM_URL = `https://github.com/${UPSTREAM}.git`;
const TARGET = "stable";
const DEFAULT_BRANCH = "main";
const FORK_SYNC_WORKFLOW_PATH = ".github/workflows/fork-stable-sync.yml";
const PUBLISH_RUN_TITLE = "Publish stable-tag candidate";
const PUBLISH_JOB_SUFFIX = " · Publish draft stable-tag candidate";
const API = process.env.GITHUB_API_URL ?? "https://api.github.com";
const RECOVERY_ONLY = process.env.FORK_SOURCE_HANDOFF_RECOVERY_ONLY === "true";
const RECOVERY_PULL = 44;
const ORIGINAL_PUBLISHER = { publisherRunId: 49776409041, publisherAttempt: 1 };
const CANDIDATE_CHECK = "Fork stable sync · Candidate validation";
const BOT_GIT_CONFIG = [
  "-c",
  "user.name=github-actions[bot]",
  "-c",
  "user.email=41898282+github-actions[bot]@users.noreply.github.com",
];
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
  const operation = method === "GET" ? "read" : "write";
  const route = path.split("?", 1)[0];
  const label = `GitHub REST ${operation} ${method} ${/^[\w./%-]+$/.test(route) ? route : "[route omitted]"}`;
  const unconfirmed = operation === "write" ? "; receipt unconfirmed" : "";
  const causeLabel = (error) => {
    const cause = error?.cause;
    const codes = ["ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN",
      "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"];
    const names = ["TypeError", "AbortError", "TimeoutError", "AggregateError"];
    return [cause?.code, error?.code].find((code) => codes.includes(code)) ??
      [cause?.name, error?.name].find((name) => names.includes(name)) ?? "unknown";
  };
  let response;
  try {
    response = await fetch(`${API}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new Error(`${label}: fetch rejected; cause=${causeLabel(error)}${unconfirmed}.`);
  }
  const requestId = response.headers.get("x-github-request-id") ?? "";
  const receipt = /^[0-9a-f:]{4,128}$/i.test(requestId) ? `; request-id=${requestId}` : "";
  let text;
  try {
    text = await response.text();
  } catch (error) {
    throw new Error(`${label}: response body unreadable after HTTP ${response.status}${receipt}; cause=${causeLabel(error)}${unconfirmed}.`);
  }
  if (!response.ok) throw new Error(`${label}: returned HTTP ${response.status}${receipt}.`);
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`${label}: invalid JSON after HTTP ${response.status}${receipt}${unconfirmed}.`);
  }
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
  const matches = [...String(body ?? "").matchAll(/<!-- fork-stable-sync tag=(v\d+\.\d+\.\d+) tag-sha=([0-9a-f]{40}) base-sha=([0-9a-f]{40}) candidate-sha=([0-9a-f]{40})(?: publish-run=(\d+) publish-attempt=(\d+))? -->/g)];
  if (matches.length !== 1 || !parseStableVersion(matches[0][1])) return null;
  const match = matches[0];
  const publisherRunId = match[5] === undefined ? undefined : Number(match[5]);
  const publisherAttempt = match[6] === undefined ? undefined : Number(match[6]);
  if (publisherRunId !== undefined && (!Number.isSafeInteger(publisherRunId) || publisherRunId < 1 ||
      !Number.isSafeInteger(publisherAttempt) || publisherAttempt < 1)) return null;
  return {
    tag: match[1],
    tagSha: match[2],
    baseSha: match[3],
    candidateSha: match[4],
    ...(publisherRunId === undefined ? {} : { publisherRunId, publisherAttempt }),
  };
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

function candidateBranch(tag, baseSha, resolutionSha) {
  const prefix = `fork-stable-sync/${tag}-${baseSha.slice(0, 12)}`;
  return resolutionSha ? `${prefix}-${resolutionSha}` : prefix;
}

function matchesCandidateBranch(branch, { tag, baseSha, candidateSha }) {
  return branch === candidateBranch(tag, baseSha) || branch === candidateBranch(tag, baseSha, candidateSha);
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
    if (!provenance || !matchesCandidateBranch(pull.head.ref, provenance)) {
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

function pinnedHandoffTag() {
  const tag = process.env.FORK_SOURCE_HANDOFF_TAG;
  if (!parseStableVersion(tag)) throw new Error("Candidate publication is disabled: the manual source handoff has no pinned bare vX.Y.Z upstream tag.");
  return tag;
}

// While FORK_STABLE_SYNC_PUBLISH is off, a manual dispatch may still publish and merge the one upstream tag the
// workflow pins for the source handoff; scheduled runs and every other tag stay disabled. Returns that tag, or null
// when publication is enabled for every eligible tag.
function publicationHandoffTag() {
  if (process.env.FORK_STABLE_SYNC_PUBLISH === "true") return null;
  if (process.env.GITHUB_EVENT_NAME !== "workflow_dispatch") {
    throw new Error("Candidate publication is disabled until FORK_STABLE_SYNC_PUBLISH is true; only a manual source handoff of the pinned tag runs without it.");
  }
  return pinnedHandoffTag();
}

// A merge Git cannot make alone is resolved by a person once, committed with the exact message and parents the bot
// would write, and pinned here by a reviewed change to main. The bot adopts that commit only for the conflicted
// merge of the same tag onto the same stable base, so a stale pin never stands in for a later merge.
function pinnedResolution() {
  const value = process.env.FORK_SOURCE_HANDOFF_RESOLUTION;
  if (value === undefined || value === "") return null;
  return fullSha(value, "Pinned source-handoff resolution");
}

function adoptResolution(resolutionSha, { tag, tagSha, stableSha }) {
  if (git(["cat-file", "-e", `${resolutionSha}^{commit}`], process.cwd(), true).status !== 0) {
    const fetched = git(["fetch", "--no-tags", "origin", resolutionSha], process.cwd(), true);
    if (fetched.status !== 0) throw new Error(`Pinned resolution ${resolutionSha} could not be fetched from the fork.`);
  }
  const message = git(["show", "-s", "--format=%B", resolutionSha]).stdout;
  const provenance = parseCandidateProvenance(undefined, message, resolutionSha);
  if (!provenance || !message.startsWith(`chore(fork-sync): merge upstream ${tag}\n`) || provenance.tag !== tag ||
      provenance.tagSha !== tagSha || provenance.baseSha !== stableSha) {
    throw new Error(`Pinned resolution ${resolutionSha} does not record the merge of ${tag} onto fork stable ${stableSha}.`);
  }
  assertCandidateParents(provenance, git(["show", "-s", "--format=%P", resolutionSha]).stdout, `Pinned resolution ${resolutionSha}`);
  return resolutionSha;
}

function assertHandoffTag(handoffTag, tag) {
  if (handoffTag && tag !== handoffTag) {
    throw new Error(`Upstream ${tag} is not the pinned source-handoff tag ${handoffTag}; another tag needs a reviewed change to the pin.`);
  }
}

function assertCandidateWorkflowContext({ requirePublish = true } = {}) {
  assertDefaultBranchContext();
  if (!new Set(["schedule", "workflow_dispatch"]).has(process.env.GITHUB_EVENT_NAME ?? "")) {
    throw new Error("Candidate validation is limited to scheduled or manual runs on the fork default branch.");
  }
  return requirePublish ? publicationHandoffTag() : null;
}

async function readCandidatePull(number) {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Candidate pull request number must be a positive integer.");
  const pull = await api(`/repos/${FORK}/pulls/${number}`);
  if (!isOwnedCandidatePull(pull) || pull.state !== "open" || pull.draft !== true) {
    throw new Error(`Pull request #${number} is not an open draft owned by the stable-tag sync bot.`);
  }
  const commit = await api(`/repos/${FORK}/commits/${pull.head.sha}`);
  const marker = parseCandidateProvenance(pull.body, commit?.commit?.message, pull.head.sha);
  if (!marker || !matchesCandidateBranch(pull.head.ref, marker)) {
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

async function validateCandidateAfterPublishHistory(number, expectedHeadSha) {
  const expectedHead = fullSha(expectedHeadSha, "Candidate head SHA");
  const { pull, marker } = await readCandidatePull(number);
  if (pull.head.sha !== expectedHead) throw new Error("Candidate pull request head changed after the requested run.");
  if (pull.base.sha !== marker.baseSha) throw new Error("Candidate pull request base changed after preparation.");
  if (git(["rev-parse", "HEAD"]).stdout !== expectedHead) {
    git(["fetch", "--no-tags", "origin", `+refs/heads/${pull.head.ref}:refs/remotes/fork/${pull.head.ref}`]);
    if (git(["rev-parse", `refs/remotes/fork/${pull.head.ref}`]).stdout !== expectedHead) {
      throw new Error("Candidate branch changed while validation was running.");
    }
  }
  assertPullMergeTree(pull, marker);
  return { pull, marker };
}

function candidateMarker({ tag, tagSha, baseSha, candidateSha, publisherRunId, publisherAttempt }) {
  return `<!-- fork-stable-sync tag=${tag} tag-sha=${tagSha} base-sha=${baseSha} candidate-sha=${candidateSha} publish-run=${publisherRunId} publish-attempt=${publisherAttempt} -->`;
}

function candidateBody({ tag, tagSha, baseSha, candidateSha, publisherRunId, publisherAttempt }) {
  const marker = candidateMarker({ tag, tagSha, baseSha, candidateSha, publisherRunId, publisherAttempt });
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

function publisherIdentity() {
  const { run_id, attempt } = currentPublisher();
  return { publisherRunId: run_id, publisherAttempt: attempt };
}

function assertGuardedPull(pull, number, candidate, publisher) {
  const expected = { ...candidate, ...publisher };
  const marker = parseCandidateMarker(pull?.body);
  if (pull?.number !== number || !isOwnedCandidatePull(pull) || pull.state !== "open" ||
      pull.draft !== true || pull.merged !== false || pull.base.repo?.full_name !== FORK ||
      pull.head.ref !== candidate.branch || pull.head.sha !== candidate.candidateSha || pull.base.sha !== candidate.baseSha ||
      !marker || !sameCandidateProvenance(marker, expected) || !pull.body.includes(candidateMarker(expected))) {
    const route = number === RECOVERY_PULL ? "Recovery" : "The pinned candidate";
    throw new Error(`${route} requires the exact open bot draft #${number} and publisher ${publisher.publisherRunId}:${publisher.publisherAttempt}.`);
  }
}

// Recovery of draft #44 and a fresh draft of the pinned resolution both carry the reviewed resolution, which fixes
// both parents, hence the full base and upstream commit, not just the branch prefix.
async function readGuardedDraft({ pull_number, head_sha, base_sha, branch }, publisher) {
  const tag = pinnedHandoffTag();
  const recovery = RECOVERY_ONLY || pull_number === RECOVERY_PULL;
  if ((recovery && pull_number !== RECOVERY_PULL) || head_sha !== pinnedResolution() ||
      branch !== candidateBranch(tag, base_sha, head_sha)) {
    throw new Error(recovery ?
      `Recovery requires the pinned resolution branch of draft #${RECOVERY_PULL}.` :
      `Pull request #${pull_number} is not the pinned resolution on its own branch.`);
  }
  const [baseSha, tagSha] = git(["show", "-s", "--format=%P", head_sha]).stdout.split(" ");
  assertStableBaseUnmoved(base_sha, baseSha);
  const candidate = { tag, tagSha, baseSha, candidateSha: head_sha, branch };
  const ref = `refs/heads/${branch}`;
  const refs = git(["ls-remote", "--heads", "origin", ref, `refs/heads/${TARGET}`]).stdout.split("\n");
  if (!refs.includes(`${head_sha}\t${ref}`) || !refs.includes(`${baseSha}\trefs/heads/${TARGET}`)) {
    throw new Error("The exact candidate branch or stable base is missing or changed.");
  }
  const pull = await api(`/repos/${FORK}/pulls/${pull_number}`);
  assertGuardedPull(pull, pull_number, candidate, publisher);
  return { pull, candidate };
}

async function recoverCandidate({ branchName, stableSha, candidateSha }) {
  if (process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" || process.env.FORK_STABLE_SYNC_EXPECTED_BASE !== stableSha) {
    throw new Error("Draft recovery needs a manual request at the exact stable base.");
  }
  const publisher = publisherIdentity();
  if (publisher.publisherRunId === ORIGINAL_PUBLISHER.publisherRunId) throw new Error("Recovery needs a fresh publisher run.");
  const { pull, candidate } = await readGuardedDraft({
    pull_number: RECOVERY_PULL, head_sha: candidateSha, base_sha: stableSha, branch: branchName,
  }, ORIGINAL_PUBLISHER);
  const body = pull.body.replace(candidateMarker({ ...candidate, ...ORIGINAL_PUBLISHER }), candidateMarker({ ...candidate, ...publisher }));
  const updated = await api(`/repos/${FORK}/pulls/${RECOVERY_PULL}`, { method: "PATCH", body: { body } });
  assertGuardedPull(updated, RECOVERY_PULL, candidate, publisher);
  if (updated.body !== body) throw new Error("GitHub did not save the exact recovery marker update.");
  return { pull: updated, candidateSha, created: false };
}

// The resolution pinned on main becomes a fresh bot draft of its own, beside draft #44, which stays as it is. The job's
// read-only token never pushes and never rewrites a draft, so the candidate branch must already hold exactly that
// resolution and no draft may be open on it yet.
async function publishPinnedCandidate(prepared) {
  const { branchName, tag, stableSha, candidateSha } = prepared;
  if (process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" || process.env.FORK_STABLE_SYNC_EXPECTED_BASE !== stableSha) {
    throw new Error("A pinned candidate needs a manual request at the exact stable base.");
  }
  if (publisherIdentity().publisherRunId === ORIGINAL_PUBLISHER.publisherRunId) {
    throw new Error("A pinned candidate needs a fresh publisher run.");
  }
  if (candidateSha !== pinnedResolution() || branchName !== candidateBranch(tag, stableSha, candidateSha)) {
    throw new Error("Only the reviewed resolution pinned on main is published as a new draft.");
  }
  return publishGeneralCandidate(prepared, { freshDraftOnly: true });
}

async function publishGeneralCandidate(
  { branchName, tag, tagSha, baseTag, baseTagSha, stableSha, priorPins, candidateSha },
  { freshDraftOnly = false } = {},
) {
  if (RECOVERY_ONLY) throw new Error("General publication is disabled during draft recovery.");
  const { publisherRunId, publisherAttempt } = publisherIdentity();
  const remote = git(["ls-remote", "origin", `refs/heads/${branchName}`]).stdout;
  const existingSha = remote ? remote.split("\t")[0] : null;
  if (freshDraftOnly && existingSha !== candidateSha) {
    throw new Error(`${branchName} must already hold the pinned resolution; the publish job never pushes it.`);
  }
  if (existingSha) {
    git(["fetch", "--no-tags", "origin", `+refs/heads/${branchName}:refs/remotes/fork/${branchName}`]);
    const parents = git(["show", "-s", "--format=%P", existingSha]).stdout;
    const candidateTree = git(["rev-parse", `${candidateSha}^{tree}`]).stdout;
    const existingTree = git(["rev-parse", `${existingSha}^{tree}`]).stdout;
    const existingMessage = git(["show", "-s", "--format=%B", existingSha]).stdout;
    const provenance = parseCandidateProvenance(undefined, existingMessage, existingSha);
    if (!provenance || provenance.tag !== tag || provenance.tagSha !== tagSha ||
        provenance.baseSha !== stableSha || existingTree !== candidateTree || !matchesCandidateBranch(branchName, provenance)) {
      throw new Error(`Existing ${branchName} does not match the exact stable/tag merge; refusing to replace it.`);
    }
    assertCandidateParents(provenance, parents, `Existing ${branchName}`);
    candidateSha = existingSha;
  } else {
    git(["push", "origin", `${candidateSha}:refs/heads/${branchName}`]);
  }

  const pullBody = candidateBody({
    tag,
    tagSha,
    baseSha: stableSha,
    candidateSha,
    publisherRunId,
    publisherAttempt,
  });
  await assertFinalRefs({ tag, tagSha, baseTag, baseTagSha, stableSha, priorPins });
  const pulls = await listStablePulls("all");
  const sameBranch = pulls.filter((pull) => pull.head?.ref === branchName && pull.base?.ref === TARGET);
  if (sameBranch.some((pull) => !isOwnedCandidatePull(pull))) {
    throw new Error(`A pull request for ${branchName} is not owned by this sync; refusing to edit it.`);
  }
  const open = sameBranch.find((pull) => pull.state === "open");
  if (open) {
    if (freshDraftOnly) {
      throw new Error(`Pull request #${open.number} is already open on ${branchName}; the pinned route only opens a fresh draft.`);
    }
    if (open.number === RECOVERY_PULL || open.draft !== true || open.base.sha !== stableSha) {
      throw new Error(`Pull request #${open.number} is not available for general publication.`);
    }
    const message = git(["show", "-s", "--format=%B", candidateSha]).stdout;
    const provenance = parseCandidateProvenance(open.body, message, open.head.sha);
    if (!provenance || open.head.sha !== candidateSha || provenance.baseSha !== stableSha ||
        provenance.tagSha !== tagSha || provenance.tag !== tag) {
      throw new Error(`Existing pull request #${open.number} does not match the candidate; refusing to update it.`);
    }
    assertCandidateParents(provenance, git(["show", "-s", "--format=%P", candidateSha]).stdout, `Existing pull request #${open.number}`);
    const updatedPull = await api(`/repos/${FORK}/pulls/${open.number}`, {
      method: "PATCH",
      body: { body: pullBody },
    });
    if (!updatedPull || updatedPull.body !== pullBody || updatedPull.head?.sha !== candidateSha ||
        updatedPull.base?.ref !== TARGET || updatedPull.draft !== true || !isOwnedCandidatePull(updatedPull)) {
      throw new Error(`GitHub did not record publish attempt ${publisherRunId}:${publisherAttempt} on pull request #${open.number}.`);
    }
    return { pull: updatedPull, candidateSha, created: false };
  }
  if (sameBranch.some((pull) => pull.state !== "open" && !pull.merged)) {
    throw new Error(`A closed candidate pull request already uses ${branchName}; refusing to reopen it automatically.`);
  }

  const title = `chore(fork-sync): merge upstream ${tag}`;
  const pull = await api(`/repos/${FORK}/pulls`, {
    method: "POST",
    body: { title, head: branchName, base: TARGET, body: pullBody, draft: true },
  });
  if (!pull || pull.head?.sha !== candidateSha || pull.base?.ref !== TARGET || pull.draft !== true || !isOwnedCandidatePull(pull)) {
    throw new Error("GitHub did not return the exact bot-owned draft candidate pull request.");
  }
  return { pull, candidateSha, created: true };
}

async function prepare(publish) {
  assertDefaultBranchContext();
  const expectedBase = process.env.FORK_STABLE_SYNC_EXPECTED_BASE ?
    fullSha(process.env.FORK_STABLE_SYNC_EXPECTED_BASE, "Expected stable base SHA") : null;
  const handoffTag = publish ? publicationHandoffTag() : expectedBase ? pinnedHandoffTag() : null;
  const resolutionSha = pinnedResolution();
  if (handoffTag && !expectedBase) throw new Error("A manual source handoff needs the exact stable base SHA it builds on.");
  const [allReleases, branch] = await Promise.all([
    releases(), api(`/repos/${FORK}/branches/${TARGET}`),
  ]);
  const release = selectStableRelease(allReleases);
  if (!release) throw new Error("No published bare vX.Y.Z upstream stable release was found.");
  assertHandoffTag(handoffTag, release.tag_name);
  const stableTags = upstreamStableTags();
  const tag = release.tag_name;
  const tagSha = fetchAndVerifyTag(tag);
  const stableSha = fullSha(branch?.commit?.sha, "Fork stable SHA");
  if (expectedBase && stableSha !== expectedBase) {
    throw new Error(`Fork stable is at ${stableSha}, not the pinned base ${expectedBase}; no candidate was prepared.`);
  }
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

  const worktree = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "fork-stable-sync-"));
  let worktreeAdded = false;
  try {
    git(["worktree", "add", "--detach", worktree, stableSha]);
    worktreeAdded = true;
    const merge = git(
      [...BOT_GIT_CONFIG, "merge", "--no-ff", "--no-commit", tagSha],
      worktree,
      true,
    );
    let candidateSha;
    if (merge.status !== 0) {
      git(["merge", "--abort"], worktree, true);
      if (!resolutionSha) {
        throw new Error(`Merge conflict while combining ${tag} with fork stable ${stableSha}; no candidate pull request was published.`);
      }
      candidateSha = adoptResolution(resolutionSha, { tag, tagSha, stableSha });
    } else {
      git(
        [
          ...BOT_GIT_CONFIG,
          "commit",
          "-m",
          `chore(fork-sync): merge upstream ${tag}`,
          "-m",
          `Upstream stable tag: ${tag}\nUpstream tag commit: ${tagSha}\nFork stable base: ${stableSha}`,
        ],
        worktree,
      );
      candidateSha = git(["rev-parse", "HEAD"], worktree).stdout;
    }
    const branchName = candidateBranch(tag, stableSha, merge.status === 0 ? undefined : candidateSha);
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

    const result = await publish({ branchName, tag, tagSha, baseTag, baseTagSha, stableSha, priorPins, candidateSha });
    await assertFinalRefs({ tag, tagSha, baseTag, baseTagSha, stableSha, priorPins });
    const candidateCheckId = await startCandidateResultCheck({
      pullNumber: result.pull.number,
      head: result.candidateSha,
      base: stableSha,
      branch: branchName,
    });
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
      candidate_check_id: candidateCheckId,
    }));
  } finally {
    if (worktreeAdded) git(["worktree", "remove", "--force", worktree], process.cwd(), true);
    rmSync(worktree, { recursive: true, force: true });
  }
}

async function validatePullRequest(number, expectedHeadSha) {
  const handoffTag = assertCandidateWorkflowContext();
  const validated = await validateCandidate(number, expectedHeadSha);
  assertHandoffTag(handoffTag, validated.marker.tag);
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
  return rows.toSorted((left, right) => {
    const dateOrder = String(right[field] ?? "").localeCompare(String(left[field] ?? ""));
    // GitHub timestamps can tie when attempts start together, so use check IDs for creation order.
    return dateOrder || Number(right.id ?? 0) - Number(left.id ?? 0);
  })[0];
}

function workflowRunKey(run) {
  const id = Number(run.id);
  const attempt = Number(run.run_attempt ?? 1);
  if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(attempt) || attempt < 1) {
    throw new Error("GitHub returned an invalid workflow run identity.");
  }
  return `${id}:${attempt}`;
}

function dispatchedRunId(value, workflow) {
  const id = Number(value);
  if ((typeof value !== "number" && typeof value !== "string") || String(id) !== String(value) || !Number.isSafeInteger(id) || id < 1) {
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

async function publisherJobForAttempt(id, attempt) {
  const jobsResponse = await api(`/repos/${FORK}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`);
  const jobs = jobsResponse?.jobs;
  if (!Array.isArray(jobs)) throw new Error("GitHub returned an invalid publish workflow job list.");
  const publishJob = jobs.find((job) => typeof job.name === "string" && job.name.endsWith(PUBLISH_JOB_SUFFIX));
  if (!publishJob) throw new Error("GitHub did not return the publish job for the latest publish attempt.");
  return publishJob;
}

async function latestCandidatePublishAttempt() {
  const publisherAttempts = [];
  let historyComplete = false;
  for (let page = 1; page <= 10; page += 1) {
    const response = await api(`/repos/${FORK}/actions/workflows/fork-stable-sync.yml/runs?branch=${DEFAULT_BRANCH}&per_page=100&page=${page}`);
    const runs = response?.workflow_runs;
    if (!Array.isArray(runs)) throw new Error("GitHub returned an invalid fork stable-sync workflow run list.");
    for (const run of runs) {
      if (run.display_title !== PUBLISH_RUN_TITLE ||
          !new Set(["schedule", "workflow_dispatch"]).has(run.event) ||
          run.head_branch !== DEFAULT_BRANCH ||
          !workflowPathMatches(run.path, FORK_SYNC_WORKFLOW_PATH, DEFAULT_BRANCH)) continue;
      const runKey = workflowRunKey(run);
      const [id, attempt] = runKey.split(":").map(Number);
      const startedAt = Date.parse(run.run_started_at ?? "");
      if (!Number.isFinite(startedAt)) {
        const publishJob = await publisherJobForAttempt(id, attempt);
        if (run.status === "completed" && publishJob.status === "completed" && publishJob.conclusion === "skipped") continue;
        throw new Error("GitHub returned a candidate publish attempt without a usable start time.");
      }
      publisherAttempts.push({ run, id, attempt, startedAt });
    }
    if (runs.length < 100) {
      historyComplete = true;
      break;
    }
  }
  if (!historyComplete) {
    throw new Error("Fork stable-sync workflow history reached GitHub's 1,000-result search limit; refusing potentially truncated publisher-attempt history.");
  }
  if (publisherAttempts.length === 0) return null;
  publisherAttempts.sort((left, right) => right.startedAt - left.startedAt);
  for (let index = 0; index < publisherAttempts.length; ) {
    const startedAt = publisherAttempts[index].startedAt;
    const tiedAttempts = [];
    while (publisherAttempts[index]?.startedAt === startedAt) {
      const { run, id, attempt } = publisherAttempts[index];
      const publishJob = await publisherJobForAttempt(id, attempt);
      if (!(run.status === "completed" && publishJob.status === "completed" && publishJob.conclusion === "skipped")) {
        tiedAttempts.push({ run, publishJob, id, attempt });
      }
      index += 1;
    }
    if (tiedAttempts.length > 1) {
      throw new Error("GitHub returned candidate publish attempts with an ambiguous start order.");
    }
    if (tiedAttempts.length === 1) return tiedAttempts[0];
  }
  return null;
}

async function assertLatestCandidatePublishAttempt(marker) {
  const latest = await latestCandidatePublishAttempt();
  if (!latest) throw new Error("GitHub did not return a publish attempt for this candidate.");
  if (latest.id !== marker.publisherRunId || latest.attempt !== marker.publisherAttempt) {
    throw new Error("Candidate pull request does not identify GitHub's latest publish run and attempt.");
  }
  if (latest.publishJob.status !== "completed" || latest.publishJob.conclusion !== "success") {
    throw new Error("GitHub's latest candidate publish job did not complete successfully.");
  }
}

function sameCandidateProvenance(left, right) {
  return left.tag === right.tag && left.tagSha === right.tagSha && left.baseSha === right.baseSha &&
    left.candidateSha === right.candidateSha && left.publisherRunId === right.publisherRunId &&
    left.publisherAttempt === right.publisherAttempt;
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
  const handoffTag = assertCandidateWorkflowContext();
  const head = fullSha(headSha, "Candidate head SHA");
  const base = fullSha(baseSha, "Stable base SHA");
  const branch = String(branchName ?? "");
  const { pull, marker } = await validateCandidate(number, head, { checkMergeTree: false });
  assertHandoffTag(handoffTag, marker.tag);
  if (pull.head.ref !== branch || pull.base.sha !== base || marker.baseSha !== base) {
    throw new Error("The candidate PR changed before its exact ref was dispatched for validation.");
  }
  const ciRunKey = candidateRunKey(number, head, "ci");
  const journeysRunKey = candidateRunKey(number, head, "journeys");
  const candidate = { pull_number: number, head_sha: head, base_sha: base, branch };
  // Only the reviewed resolution, recovered or freshly published, runs its journeys on the self-hosted Mac.
  const guarded = RECOVERY_ONLY || number === RECOVERY_PULL || head === pinnedResolution();
  if (guarded) await readGuardedDraft(candidate, publisherIdentity());
  const ciDispatch = await api(`/repos/${FORK}/actions/workflows/${CHECK_WORKFLOWS.ci.dispatch}/dispatches`, {
    method: "POST",
    body: { ref: branch, inputs: { candidate_run: ciRunKey }, return_run_details: true },
  });
  const ciRunId = dispatchedRunId(ciDispatch?.workflow_run_id, "ci.yml");
  if (guarded) await readGuardedDraft(candidate, publisherIdentity());
  const journeysDispatch = await api(`/repos/${FORK}/actions/workflows/${CHECK_WORKFLOWS.journeys.dispatch}/dispatches`, {
    method: "POST",
    body: {
      ref: branch,
      inputs: {
        candidate_run: journeysRunKey,
        files: CANDIDATE_JOURNEYS,
        platforms: "both",
        base,
        ...(guarded ? { mac_runner: "mini-mac-journeys" } : {}),
      },
      return_run_details: true,
    },
  });
  console.log(JSON.stringify({
    outcome: "candidate-checks-dispatched",
    candidate_sha: head,
    pull_number: number,
    branch,
    ci_run_id: ciRunId,
    journeys_run_id: dispatchedRunId(journeysDispatch?.workflow_run_id, "journeys.yml"),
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

// GitHub silently truncates external_id at 255 characters. Hash exactly the JSON stored in output.text.
function candidateExternalId(text) {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

function parseCandidateRunPins(check, number, headSha, baseSha, branch) {
  const value = check.output?.text;
  if (typeof value !== "string" || check.external_id !== candidateExternalId(value)) {
    throw new Error("The completed candidate check external_id does not match its attempt record in output.text.");
  }
  let pins;
  try {
    pins = JSON.parse(value);
  } catch {
    throw new Error("The candidate result does not record its dispatched workflow runs.");
  }
  const publisher = pins?.publisher;
  const candidate = pins?.candidate;
  if (pins?.version !== 1 || !Number.isSafeInteger(publisher?.run_id) || publisher.run_id < 1 ||
      !Number.isSafeInteger(publisher?.attempt) || publisher.attempt < 1 ||
      !Number.isSafeInteger(check.id) || check.id < 1 || publisher.check_run_id !== check.id ||
      candidate?.pull_number !== number || candidate?.head_sha !== headSha || candidate?.base_sha !== baseSha ||
      candidate?.branch !== branch) {
    throw new Error("The candidate result is not bound to the latest published validation attempt and its exact pins.");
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
    identities.push(`${match[3]}:${match[4]}`);
  }
  if (identities[0] !== identities[1] || identities[0] !== `${publisher.run_id}:${publisher.attempt}`) {
    throw new Error("The CI and journeys runs were not dispatched by the latest candidate validation attempt.");
  }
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
  const pins = parseCandidateRunPins(candidateCheck, pull.number, marker.candidateSha, marker.baseSha, pull.head.ref);
  if (marker.publisherRunId !== pins.publisher.run_id || marker.publisherAttempt !== pins.publisher.attempt) {
    throw new Error("The passing candidate-validation check does not match the latest candidate publish attempt.");
  }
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
  const handoffTag = publicationHandoffTag();
  const expectedHead = fullSha(expectedHeadSha, "Expected candidate head SHA");
  const expectedBase = fullSha(expectedBaseSha, "Expected stable base SHA");
  const { pull, marker } = await readCandidatePull(number);
  assertHandoffTag(handoffTag, marker.tag);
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
  await assertLatestCandidatePublishAttempt(marker);
  await assertCandidateChecksPassed(pull, marker);

  const checkedCandidate = await validateCandidate(number, expectedHead);
  await assertCandidateChecksPassed(checkedCandidate.pull, checkedCandidate.marker);
  if (!sameCandidateProvenance(marker, checkedCandidate.marker)) {
    throw new Error("Candidate provenance changed while its exact checks were being rechecked.");
  }
  const finalCandidate = await validateCandidate(number, expectedHead);
  if (!sameCandidateProvenance(checkedCandidate.marker, finalCandidate.marker)) {
    throw new Error("Candidate provenance changed while its final check result was being revalidated.");
  }
  await assertLatestCandidatePublishAttempt(finalCandidate.marker);
  await assertCandidateChecksPassed(finalCandidate.pull, finalCandidate.marker);
  const candidateAfterPublishHistory = await validateCandidateAfterPublishHistory(number, expectedHead);
  if (!sameCandidateProvenance(finalCandidate.marker, candidateAfterPublishHistory.marker)) {
    throw new Error("Candidate provenance changed after the latest publish attempt was checked.");
  }
  assertTagUnmoved(marker.tagSha, fetchAndVerifyTag(marker.tag));
  const push = git(["push", "--porcelain", `--force-with-lease=refs/heads/${TARGET}:${expectedBase}`, "origin", `${expectedHead}:refs/heads/${TARGET}`], process.cwd(), true);
  let writeOutcome;
  if (push.status === 0) {
    const updateLine = push.stdout.split(/\r?\n/).find((line) => line.includes(`:refs/heads/${TARGET}\t`));
    const updateStatus = updateLine?.[0];
    if (updateStatus === " ") writeOutcome = "confirmed-updated";
    else if (updateStatus === "=") writeOutcome = "confirmed-no-op";
    else writeOutcome = "unknown";
  } else {
    const currentStableSha = git(["ls-remote", "origin", `refs/heads/${TARGET}`]).stdout.split("\t")[0];
    if (currentStableSha !== expectedHead) {
      if (currentStableSha !== expectedBase) throw new Error("Fork stable moved before the guarded candidate update.");
      throw new Error(`git push failed: ${push.stderr || push.stdout}`);
    }
    writeOutcome = "unknown";
  }

  const stableUpdatePerformed = writeOutcome === "confirmed-updated" ? true :
    writeOutcome === "confirmed-no-op" ? false : null;
  let stableRefSha;
  let stableBranchSha;
  let tagRefMatches = false;
  let tagAncestryVerified = false;
  let verificationError;
  try {
    stableRefSha = git(["ls-remote", "origin", `refs/heads/${TARGET}`]).stdout.split("\t")[0];
    const stableBranch = await api(`/repos/${FORK}/branches/${TARGET}`);
    stableBranchSha = stableBranch?.commit?.sha;
    tagRefMatches = fetchAndVerifyTag(marker.tag) === marker.tagSha;
    tagAncestryVerified = Boolean(stableRefSha) && isAncestor(marker.tagSha, stableRefSha);
    if (!tagRefMatches) verificationError = `Upstream tag ${marker.tag} moved after the stable write.`;
    else if (stableRefSha !== expectedHead || stableBranchSha !== expectedHead) {
      verificationError = "The stable ref did not remain at the exact candidate after the guarded update.";
    } else if (!tagAncestryVerified) verificationError = "The landed stable ref lost its upstream tag ancestry.";
  } catch (error) {
    verificationError = error instanceof Error ? error.message : String(error);
  }
  if (verificationError) {
    console.log(JSON.stringify({
      outcome: writeOutcome === "unknown" ? "write-outcome-unknown" : "landed-provenance-unverified",
      write_outcome: writeOutcome,
      stable_update_performed: stableUpdatePerformed,
      stable_ref: `refs/heads/${TARGET}`,
      observed_stable_sha: stableRefSha ?? null,
      landed_stable_sha: stableRefSha === expectedHead ? stableRefSha : null,
      stable_branch_sha: stableBranchSha ?? null,
      base_sha: expectedBase,
      tag: marker.tag,
      tag_sha: marker.tagSha,
      tag_ref_matches: tagRefMatches,
      tag_ancestry_verified: tagAncestryVerified,
      source_handoff_eligible: false,
      verification_error: verificationError,
    }));
    process.exitCode = 1;
    return;
  }
  if (writeOutcome === "unknown") {
    console.log(JSON.stringify({
      outcome: "write-outcome-unknown",
      write_outcome: writeOutcome,
      stable_update_performed: null,
      stable_ref: `refs/heads/${TARGET}`,
      observed_stable_sha: stableRefSha,
      landed_stable_sha: stableRefSha,
      base_sha: expectedBase,
      tag: marker.tag,
      tag_sha: marker.tagSha,
      tag_ref_matches: true,
      tag_ancestry_verified: true,
      source_handoff_eligible: false,
    }));
    process.exitCode = 1;
    return;
  }
  const updated = writeOutcome === "confirmed-updated";
  console.log(JSON.stringify({
    outcome: updated ? "merged" : "already-landed",
    write_outcome: writeOutcome,
    stable_update_performed: updated,
    source_handoff_eligible: true,
    stable_ref: `refs/heads/${TARGET}`,
    pull_number: number,
    landed_stable_sha: stableRefSha,
    base_sha: expectedBase,
    tag: marker.tag,
    tag_sha: marker.tagSha,
    tag_ref_matches: true,
    tag_ancestry_verified: true,
  }));
}

function assertCandidateRunKey(key, number, headSha, kind) {
  if (key !== candidateRunKey(number, headSha, kind)) throw new Error(`The ${kind} workflow run key does not match this candidate attempt.`);
  return key;
}

function currentPublisher() {
  const runId = Number(process.env.GITHUB_RUN_ID);
  const runAttempt = Number(process.env.GITHUB_RUN_ATTEMPT);
  if (String(runId) !== process.env.GITHUB_RUN_ID || String(runAttempt) !== process.env.GITHUB_RUN_ATTEMPT ||
      !Number.isSafeInteger(runId) || runId < 1 || !Number.isSafeInteger(runAttempt) || runAttempt < 1) {
    throw new Error("Candidate check run identity is missing.");
  }
  return { run_id: runId, attempt: runAttempt };
}

function startingCandidatePins(candidate) {
  return { version: 1, publisher: currentPublisher(), candidate };
}

// Observed values come from GitHub's answer: print only short plain tokens, never arbitrary response text.
function shownCheckValue(value) {
  if (value === undefined) return "missing";
  if (value === null || Number.isSafeInteger(value)) return String(value);
  if (typeof value === "string" && /^[\w .:·/-]{1,100}$/u.test(value)) return JSON.stringify(value);
  return typeof value === "string" ? `[${value.length}-character string omitted]` : `[${typeof value} omitted]`;
}

// `source` names which GitHub answer was read, so a refusal tells a stale read-back from a bad write response.
function assertCandidateRecord(check, id, pins, conclusion, source) {
  const status = conclusion ? "completed" : "in_progress";
  const differences = [
    ["id", check?.id, id],
    ["name", check?.name, CANDIDATE_CHECK],
    ["head_sha", check?.head_sha, pins.candidate.head_sha],
    ["app.slug", check?.app?.slug, "github-actions"],
    ["status", check?.status, status],
    ["conclusion", check?.conclusion ?? null, conclusion],
  ].filter(([, observed, expected]) => observed !== expected)
    .map(([field, observed, expected]) => `${field} expected ${shownCheckValue(expected)}, observed ${shownCheckValue(observed)}`);
  if (differences.length > 0) {
    throw new Error(`GitHub's ${source} did not return the exact ${status} candidate check ${id}: ${differences.join("; ")}.`);
  }
  const text = JSON.stringify(pins);
  const externalId = candidateExternalId(text);
  if (check.external_id !== externalId) {
    throw new Error(`The ${status} candidate check external_id in GitHub's ${source} does not match the expected validation attempt for check ${id}: expected ${externalId}, observed ${shownCheckValue(check.external_id)}.`);
  }
  if (check.output?.text !== text) {
    const observed = typeof check.output?.text === "string" ? `${check.output.text.length} characters` : shownCheckValue(check.output?.text);
    throw new Error(`The ${status} candidate check output.text in GitHub's ${source} does not match the expected validation attempt for check ${id}: expected ${text.length} characters, observed ${observed}.`);
  }
}

async function writeCandidateRecord({ pins, title, summary, conclusion = null, startedAt }) {
  const { run_id: runId, check_run_id: checkId } = pins.publisher;
  const server = process.env.GITHUB_SERVER_URL ?? "https://github.com";
  const text = JSON.stringify(pins);
  const path = `/repos/${FORK}/check-runs`;
  if (RECOVERY_ONLY || pins.candidate.pull_number === RECOVERY_PULL || pins.candidate.head_sha === pinnedResolution()) {
    await readGuardedDraft(pins.candidate, publisherIdentity());
  }
  const result = await api(checkId ? `${path}/${checkId}` : path, {
    method: checkId ? "PATCH" : "POST",
    body: {
      ...(checkId
        ? { status: "completed", conclusion, completed_at: new Date().toISOString() }
        : { name: CANDIDATE_CHECK, head_sha: pins.candidate.head_sha, status: "in_progress", started_at: startedAt }),
      external_id: candidateExternalId(text),
      details_url: `${server}/${FORK}/actions/runs/${runId}`,
      output: { title, summary, text },
    },
  });
  const id = checkId ?? result?.id;
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("GitHub did not return a candidate check run ID.");
  assertCandidateRecord(result, id, pins, conclusion, `${checkId ? "PATCH" : "POST"} response`);
  assertCandidateRecord(await api(`${path}/${id}`), id, pins, conclusion, "read-back after the write");
  return id;
}

async function startCandidateResultCheck({ pullNumber, head, base, branch }) {
  const pins = startingCandidatePins({ pull_number: pullNumber, head_sha: head, base_sha: base, branch });
  const response = await api(`/repos/${FORK}/commits/${head}/check-runs?per_page=100`);
  if (!Array.isArray(response?.check_runs)) throw new Error("GitHub did not return candidate check runs before starting validation.");
  const prior = latestByDate(response.check_runs.filter((check) => check.name === CANDIDATE_CHECK && check.head_sha === head), "started_at");
  const priorTime = Date.parse(prior?.started_at ?? "");
  const startedAt = new Date(Math.max(Date.now(), Number.isFinite(priorTime) ? priorTime + 1 : 0)).toISOString();
  return writeCandidateRecord({
    pins,
    startedAt,
    title: "Candidate validation is running",
    summary: "This attempt is not mergeable until its exact checks and build finish successfully.",
  });
}

async function completeCandidateResultCheck({ checkId, candidate, result, conclusion, title, summary }) {
  const id = Number(checkId);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Candidate check run ID is missing.");
  const starting = startingCandidatePins(candidate);
  const check = await api(`/repos/${FORK}/check-runs/${id}`);
  assertCandidateRecord(check, id, starting, null, "read before completing");
  const pins = { ...starting, publisher: { ...starting.publisher, check_run_id: id }, ...result };
  await writeCandidateRecord({ pins, conclusion, title, summary });
}

async function recordCandidateCheck(number, headSha, baseSha, branchName, ciRunIdValue, journeysRunIdValue, ciKeyValue, journeysKeyValue, checkRunId) {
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
  const candidate = { pull_number: number, head_sha: head, base_sha: base, branch };
  await completeCandidateResultCheck({
    checkId: checkRunId,
    candidate,
    result: runPins,
    conclusion,
    title: conclusion === "success" ? "Candidate validation passed" : "Candidate validation did not pass",
    summary,
  });
  console.log(JSON.stringify({ outcome: "candidate-check-recorded", conclusion, candidate_sha: head, pull_number: number }));
}

async function recordCandidateDispatchFailure(number, headSha, baseSha, branchName, checkRunId) {
  assertCandidateWorkflowContext({ requirePublish: false });
  const head = fullSha(headSha, "Candidate head SHA");
  const base = fullSha(baseSha, "Stable base SHA");
  const branch = String(branchName ?? "");
  const { pull, marker } = await readCandidatePull(number);
  if (pull.head.sha !== head || marker.candidateSha !== head || pull.base.sha !== base || marker.baseSha !== base || pull.head.ref !== branch) {
    throw new Error("The published candidate changed before its failed dispatch result could be recorded.");
  }
  const candidate = { pull_number: number, head_sha: head, base_sha: base, branch };
  await completeCandidateResultCheck({
    checkId: checkRunId,
    candidate,
    result: { dispatch: { state: "failed" } },
    conclusion: "failure",
    title: "Candidate checks were not dispatched",
    summary: "This candidate cannot be merged. The publish attempt did not obtain exact run IDs for both required workflows, so this attempt has no accepted candidate checks.",
  });
  console.log(JSON.stringify({ outcome: "candidate-dispatch-failure-recorded", conclusion: "failure", candidate_sha: head, pull_number: number }));
}

function usage() {
  console.error("Usage: fork-stable-sync.mjs --dry-run | --publish | --publish-pinned | --publish-general | --validate-candidate PULL HEAD_SHA | --dispatch-candidate-checks PULL HEAD_SHA BASE_SHA BRANCH | --record-candidate-check PULL HEAD_SHA BASE_SHA BRANCH CI_RUN_ID JOURNEYS_RUN_ID CI_RUN_KEY JOURNEYS_RUN_KEY | --record-candidate-dispatch-failure PULL HEAD_SHA BASE_SHA BRANCH | --merge-candidate PULL HEAD_SHA BASE_SHA");
  process.exitCode = 2;
}

async function main(args) {
  if (args.length === 1 && args[0] === "--dry-run") return prepare();
  if (args.length === 1 && args[0] === "--publish") return prepare(recoverCandidate);
  if (args.length === 1 && args[0] === "--publish-pinned") return prepare(publishPinnedCandidate);
  if (args.length === 1 && args[0] === "--publish-general") return prepare(publishGeneralCandidate);
  if (args.length === 3 && args[0] === "--validate-candidate") {
    return validatePullRequest(Number(args[1]), args[2]);
  }
  if (args.length === 5 && args[0] === "--dispatch-candidate-checks") {
    return dispatchCandidateChecks(Number(args[1]), args[2], args[3], args[4]);
  }
  if (args.length === 10 && args[0] === "--record-candidate-check") {
    return recordCandidateCheck(Number(args[1]), args[2], args[3], args[4], args[5], args[6], args[7], args[8], args[9]);
  }
  if (args.length === 6 && args[0] === "--record-candidate-dispatch-failure") {
    return recordCandidateDispatchFailure(Number(args[1]), args[2], args[3], args[4], args[5]);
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
