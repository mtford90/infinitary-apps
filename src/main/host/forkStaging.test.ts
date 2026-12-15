import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { forkUpdateDriver, installedForkUpdateDriver } from "./forkStaging";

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
  // INFI-20: the packaged fork stages only a private receipt's named archive and verifies its bytes.
  it("requires an owner-only receipt and checks the digest-named private archive", async () => {
    const dataDir = scratchDir("fork-inbox-");
    const inbox = join(dataDir, "fork-update", "inbox");
    mkdirSync(inbox, { recursive: true, mode: 0o700 });
    const receipt = join(inbox, "offer.json");
    writeFileSync(
      receipt,
      JSON.stringify({
        commit: candidate.commit,
        version: candidate.version,
        sha256: candidate.sha256,
      }),
    );
    chmodSync(receipt, 0o644);
    copyFileSync(candidate.archive, join(inbox, `${candidate.sha256}.zip`));
    const driver = installedForkUpdateDriver({
      ...candidate,
      dataDir,
      executable: process.execPath,
      switchProfile: true,
      signal: new AbortController().signal,
    });
    await expect(driver.prepare()).rejects.toThrow("fork-inbox-receipt-not-private");
    chmodSync(receipt, 0o600);
    await expect(driver.prepare()).rejects.toThrow("fork-archive-digest-mismatch");
    expect(readdirSync(join(dataDir, "fork-update", "staged"))).toEqual([]);
  });

  it("cleans the failed candidate and leaves the last good stage alone on a digest mismatch", async () => {
    const stagingRoot = scratchDir("fork-stage-");
    const previous = join(stagingRoot, "candidate-previous");
    mkdirSync(previous);
    const kept = join(previous, "phone-logs-sample.zip");
    copyFileSync(fixture("phone-logs-sample.zip"), kept);
    await expect(
      forkUpdateDriver({
        ...candidate,
        stagingRoot,
        signal: new AbortController().signal,
        readArtifact: async () => candidate,
        armTrial: async () => {
          throw new Error("unexpected-fork-activation");
        },
      }).prepare(),
    ).rejects.toThrow("fork-archive-digest-mismatch");
    expect(readdirSync(stagingRoot)).toEqual(["candidate-previous"]);
    expect(readFileSync(kept)).toEqual(otherBytes);
  });

  it("rejects a same-version candidate before creating a stage", async () => {
    const root = scratchDir("fork-stage-");
    await expect(
      forkUpdateDriver({
        ...candidate,
        stagingRoot: join(root, "stage"),
        currentVersion: candidate.version,
        signal: new AbortController().signal,
        readArtifact: async () => candidate,
        armTrial: async () => {
          throw new Error("unexpected-fork-activation");
        },
      }).prepare(),
    ).rejects.toThrow("fork-candidate-not-newer");
    expect(readdirSync(root)).toEqual([]);
  });
});
