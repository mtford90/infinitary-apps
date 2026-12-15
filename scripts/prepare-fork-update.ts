#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { parseCandidateCommitMessage } from "./fork-stable-sync.mjs";
import { openModuleRunner, REPO_ROOT } from "./moduleRunner.ts";

interface SourceHandoff {
  outcome: "merged" | "already-landed";
  write_outcome: "confirmed-updated" | "confirmed-no-op";
  stable_update_performed: boolean;
  landed_stable_sha: string;
  base_sha: string;
  tag: string;
  tag_sha: string;
}

function readHandoff(path: string): SourceHandoff {
  const schema: object = JSON.parse(
    readFileSync(new URL("./fork-stable-sync-output.schema.json", import.meta.url), "utf8"),
  );
  const validate = new Ajv2020().compile<SourceHandoff>(schema);
  const handoff: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!validate(handoff)) throw new Error("Expected an eligible stable-tag sync handoff.");
  const updated = handoff.outcome === "merged";
  if (
    handoff.stable_update_performed !== updated ||
    handoff.write_outcome !== (updated ? "confirmed-updated" : "confirmed-no-op")
  ) {
    throw new Error("The stable-tag sync handoff reports inconsistent write outcomes.");
  }
  return handoff;
}

async function prepare(handoffPath: string, mirrorPath: string, scratchParent: string) {
  const handoff = readHandoff(handoffPath);
  const mirror = pathToFileURL(realpathSync(mirrorPath)).href;
  const parent = realpathSync(scratchParent);
  const modules = await openModuleRunner();
  let env: NodeJS.ProcessEnv;
  try {
    const { hostEnv } = await modules.import<typeof import("../src/core/hostEnv.ts")>(
      join(REPO_ROOT, "src/core/hostEnv.ts"),
    );
    env = hostEnv();
  } finally {
    await modules.close();
  }
  // A release checkout must not inherit URL rewriting, object overrides, or checkout filters.
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  Object.assign(env, {
    GIT_ALLOW_PROTOCOL: "file",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
  });
  const checkout = mkdtempSync(join(parent, "fork-update-source-"));
  function git(...args: string[]): string {
    const result = spawnSync("git", args, { cwd: checkout, encoding: "utf8", env });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
    return result.stdout.trim();
  }
  try {
    const { landed_stable_sha: source, base_sha: base, tag, tag_sha: tagSha } = handoff;
    git("init", "--quiet", "--template=");
    git("fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--", mirror, source);
    if (
      git("cat-file", "-t", source) !== "commit" ||
      git("show", "-s", "--format=%P", source) !== `${base} ${tagSha}` ||
      git("cat-file", "-t", tagSha) !== "commit"
    ) {
      throw new Error("The landed commit does not have the recorded stable base and peeled tag as its parents.");
    }
    const provenance = parseCandidateCommitMessage(git("show", "-s", "--format=%B", source));
    if (provenance?.tag !== tag || provenance.tagSha !== tagSha || provenance.baseSha !== base) {
      throw new Error("The landed commit provenance does not match the saved stable-tag handoff.");
    }
    git("checkout", "--quiet", "--detach", source);
    return { checkout, source_sha: git("rev-parse", "HEAD"), tag, tag_sha: tagSha };
  } catch (error) {
    rmSync(checkout, { recursive: true, force: true });
    throw error;
  }
}

try {
  const [handoff, mirror, scratch, ...extra] = process.argv.slice(2);
  if (!handoff || !mirror || !scratch || extra.length) {
    throw new Error("Usage: node scripts/prepare-fork-update.ts HANDOFF_JSON LOCAL_MIRROR SCRATCH_PARENT");
  }
  console.log(JSON.stringify(await prepare(handoff, mirror, scratch)));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
