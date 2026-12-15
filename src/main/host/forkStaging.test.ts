import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { stageForkBundle } from "./forkStaging";

const fixture = (name: string) =>
  fileURLToPath(new URL(`../../../tests/fixtures/forge/${name}`, import.meta.url));
const otherBytes = readFileSync(fixture("phone-logs-sample.zip"));
const candidate = {
  archive: fixture("measurement.zip"),
  sha256: createHash("sha256").update(otherBytes).digest("hex"),
  commit: "e1a49e60785e3c57bafb1899283b77f2e7fe18fa",
  version: "0.8.19",
  currentVersion: "0.8.18",
  publisher: { teamId: "DEVTEAM123", bundleId: "com.getinfinitary.infinitary.dev" },
};

// INFI-14 signed staging leaves the existing app and last good candidate available.
describe("staging a fork archive", () => {
  it("cleans the failed candidate and leaves the last good stage alone on a digest mismatch", async () => {
    const stagingRoot = scratchDir("fork-stage-");
    const previous = join(stagingRoot, "candidate-previous");
    mkdirSync(previous);
    const kept = join(previous, "phone-logs-sample.zip");
    copyFileSync(fixture("phone-logs-sample.zip"), kept);
    await expect(
      stageForkBundle({ ...candidate, stagingRoot, signal: new AbortController().signal }),
    ).rejects.toThrow("The fork archive digest does not match.");
    expect(readdirSync(stagingRoot)).toEqual(["candidate-previous"]);
    expect(readFileSync(kept)).toEqual(otherBytes);
  });

  it("rejects a same-version candidate before creating a stage", async () => {
    const root = scratchDir("fork-stage-");
    await expect(
      stageForkBundle({
        ...candidate,
        stagingRoot: join(root, "stage"),
        currentVersion: candidate.version,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("The fork candidate does not name a newer pinned build.");
    expect(readdirSync(root)).toEqual([]);
  });
});
