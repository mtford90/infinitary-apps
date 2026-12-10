#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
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

export function selectStableRelease(releases) {
  return releases
    .filter((release) => release.draft === false && release.prerelease === false &&
      typeof release.published_at === "string" && release.published_at.length > 0 &&
      parseStableVersion(release.tag_name))
    .sort((left, right) => compareStableVersions(right.tag_name, left.tag_name))[0] ?? null;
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

async function api(path, method = "GET", body) {
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(`${API}${path}`, { method, headers, body: body && JSON.stringify(body) });
  if (!response.ok) throw new Error(`GitHub ${method} ${path} returned HTTP ${response.status}.`);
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

async function closeStaleCandidates(tag, currentBase, currentTagSha, keepNumber, closeIntegrated = false) {
  for (let page = 1; page <= 10; page += 1) {
    const pulls = await api(`/repos/${FORK}/pulls?state=open&base=${TARGET}&per_page=100&page=${page}`);
    if (!Array.isArray(pulls)) throw new Error("Fork pull request response was not a list.");
    for (const pull of pulls) {
      const body = pull.body ?? "";
      const marker = /<!-- fork-stable-sync tag=(v\d+\.\d+\.\d+) tag-sha=([0-9a-f]{40}) base-sha=([0-9a-f]{40}) candidate-sha=([0-9a-f]{40}) -->/.exec(body);
      if (pull.number === keepNumber || !pull.head.ref.startsWith("fork-stable-sync/") || !marker) continue;
      const obsolete = closeIntegrated || marker[1] !== tag || marker[2] !== currentTagSha || marker[3] !== currentBase;
      if (!obsolete) continue;
      await api(`/repos/${FORK}/pulls/${pull.number}`, "PATCH", { state: "closed" });
    }
    if (pulls.length < 100) return;
  }
  throw new Error("Fork has more than 1,000 open stable PRs; refusing partial stale-candidate cleanup.");
}

function peeledCommit(tag) {
  const lines = git(["ls-remote", "--tags", UPSTREAM_URL, `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).stdout.split("\n");
  const peeled = lines.find((line) => line.endsWith(`refs/tags/${tag}^{}`));
  const direct = lines.find((line) => line.endsWith(`refs/tags/${tag}`));
  const sha = (peeled ?? direct)?.split("\t")[0];
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Could not resolve the peeled commit for ${tag}.`);
  return sha;
}

function isAncestor(ancestor, descendant) {
  return git(["merge-base", "--is-ancestor", ancestor, descendant], process.cwd(), true).status === 0;
}

function appendOutput(values) {
  if (!process.env.GITHUB_OUTPUT) return;
  const rows = Object.entries(values).map(([name, value]) => `${name}=${value}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `${rows.join("\n")}\n`);
}

async function prepare({ dryRun }) {
  if (process.env.GITHUB_REPOSITORY && process.env.GITHUB_REPOSITORY.toLowerCase() !== FORK) {
    throw new Error(`This workflow is scoped to ${FORK}.`);
  }
  const token = process.env.GITHUB_TOKEN;
  if (!dryRun && (!token || process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_REF !== "refs/heads/main")) {
    throw new Error("Only the fork's main-branch workflow may publish a stable candidate.");
  }
  const [allReleases, branch] = await Promise.all([
    releases(), api(`/repos/${FORK}/branches/${TARGET}`),
  ]);
  const release = selectStableRelease(allReleases);
  if (!release) throw new Error("No published bare vX.Y.Z upstream stable release was found.");
  const tag = release.tag_name;
  const tagSha = peeledCommit(tag);
  git(["fetch", "--no-tags", "--force", UPSTREAM_URL, `+refs/tags/${tag}:refs/tags/infinitary-upstream/${tag}`]);
  assertTagUnmoved(tagSha, git(["rev-parse", `refs/tags/infinitary-upstream/${tag}^{commit}`]).stdout);
  assertTagUnmoved(tagSha, peeledCommit(tag));

  const stableSha = branch.commit.sha;
  git(["fetch", "--no-tags", "origin", `+refs/heads/${TARGET}:refs/remotes/fork/${TARGET}`]);
  assertStableBaseUnmoved(stableSha, git(["rev-parse", `refs/remotes/fork/${TARGET}`]).stdout);
  const manifest = JSON.parse(git(["show", `${stableSha}:package.json`]).stdout);
  const baseTag = `v${manifest.version}`;
  if (!parseStableVersion(baseTag)) throw new Error(`Fork stable package version ${manifest.version} is not a bare stable version.`);
  const baseRelease = allReleases.find((item) => item.tag_name === baseTag && item.draft === false && item.prerelease === false);
  if (!baseRelease || typeof baseRelease.published_at !== "string" || !baseRelease.published_at) {
    throw new Error(`Fork stable version ${baseTag} is not a published upstream stable release.`);
  }
  const baseTagSha = peeledCommit(baseTag);
  git(["fetch", "--no-tags", "--force", UPSTREAM_URL, `+refs/tags/${baseTag}:refs/tags/infinitary-upstream/${baseTag}`]);
  assertTagUnmoved(baseTagSha, git(["rev-parse", `refs/tags/infinitary-upstream/${baseTag}^{commit}`]).stdout);
  assertTagUnmoved(baseTagSha, peeledCommit(baseTag));
  const disposition = validateSyncAncestry({
    baseTag,
    selectedTag: tag,
    baseInStable: isAncestor(baseTagSha, stableSha),
    baseInSelected: isAncestor(baseTagSha, tagSha),
    selectedInStable: isAncestor(tagSha, stableSha),
  });
  if (disposition === "already-integrated") {
    if (!dryRun) await closeStaleCandidates(tag, stableSha, tagSha, null, true);
    console.log(JSON.stringify({ outcome: "already-integrated", tag, tagSha, stableSha, dryRun }));
    appendOutput({ outcome: "already-integrated", published: "false" });
    return;
  }

  const branchName = `fork-stable-sync/${tag}-${stableSha.slice(0, 12)}`;
  const remoteCandidate = git(["ls-remote", "origin", `refs/heads/${branchName}`]).stdout;
  if (!dryRun) await closeStaleCandidates(tag, stableSha, tagSha, null);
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
    if (!dryRun) {
      if (!existingSha) git(["push", "origin", `HEAD:refs/heads/${branchName}`], worktree);
      const body = [
        `Nightly stable-tag candidate for ${tag}.`,
        "",
        `- Upstream tag commit: \`${tagSha}\``,
        `- Fork stable base: \`${stableSha}\``,
        `- Combined candidate commit: \`${candidateSha}\``,
        "",
        "GitHub Actions and the selected journey workflows check this exact candidate.",
        "Automation never merges it; wait for both checks before merging.",
        "Fork stable remains unprotected, so other updates are not blocked by this candidate.",
        "Merge this candidate with a merge commit, not by squashing or rebasing; those methods discard the upstream tag ancestry and later syncs will refuse the resulting history.",
        "No release artifact or deployment pointer is changed.",
        "",
        `<!-- fork-stable-sync tag=${tag} tag-sha=${tagSha} base-sha=${stableSha} candidate-sha=${candidateSha} -->`,
      ].join("\n");
      const existing = await api(`/repos/${FORK}/pulls?state=open&head=${encodeURIComponent(`${FORK.split("/")[0]}:${branchName}`)}&base=${TARGET}`);
      let pull;
      if (existing.length) {
        pull = existing[0];
        if (pull.head.sha !== candidateSha) throw new Error("The open candidate PR does not point to the prepared candidate commit.");
        await api(`/repos/${FORK}/pulls/${pull.number}`, "PATCH", { body });
      } else {
        pull = await api(`/repos/${FORK}/pulls`, "POST", {
          title: `chore(fork-sync): merge upstream ${tag}`,
          head: branchName,
          base: TARGET,
          body,
          maintainer_can_modify: false,
        });
      }
      try {
        assertTagUnmoved(tagSha, peeledCommit(tag));
        assertStableBaseUnmoved(stableSha, (await api(`/repos/${FORK}/branches/${TARGET}`)).commit.sha);
      } catch (error) {
        await api(`/repos/${FORK}/pulls/${pull.number}`, "PATCH", { state: "closed" });
        throw new Error(`The tag or stable base moved after candidate publication; the stale PR was closed. ${error.message}`);
      }
      const output = {
        outcome: "candidate",
        published: "true",
        branch: branchName,
        candidate_sha: candidateSha,
        base_sha: stableSha,
        tag,
        tag_sha: tagSha,
        pull_number: String(pull.number),
      };
      console.log(JSON.stringify(output));
      appendOutput(output);
    } else {
      const output = { outcome: "dry-run", published: "false", branch: branchName, candidate_sha: candidateSha, base_sha: stableSha, tag, tag_sha: tagSha };
      console.log(JSON.stringify(output));
      appendOutput(output);
    }
  } finally {
    if (worktreeAdded) git(["worktree", "remove", "--force", worktree], process.cwd(), true);
    rmSync(worktree, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dryRun = process.argv.includes("--dry-run");
  prepare({ dryRun }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
