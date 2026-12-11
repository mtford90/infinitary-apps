import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  assertPersistedFormatsSupported,
  markStandingSecretFormat,
  recordPersistedFormat,
  UnsupportedSavedDataError,
} from "./savedDataCompatibility";

// INFI-7: a standing rule must not be written while an older build can open
// the profile, while legacy profiles without one retain their marker.
describe("standing Secrets format boundary", () => {
  it("advances the legacy marker before a standing rule is written", () => {
    const dir = scratchDir("standing-format-");
    const marker = join(dir, "saved-data-format.json");
    recordPersistedFormat(dir);
    expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ schemaVersion: 1, revision: 1 });
    markStandingSecretFormat(dir);
    expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ schemaVersion: 1, revision: 2 });
    expect(() => assertPersistedFormatsSupported(dir)).not.toThrow();
  });

  it("does not overwrite an unsupported marker", () => {
    const dir = scratchDir("standing-format-future-");
    const marker = join(dir, "saved-data-format.json");
    const future = '{"schemaVersion":1,"revision":3}\n';
    writeFileSync(marker, future);
    expect(() => markStandingSecretFormat(dir)).toThrow(UnsupportedSavedDataError);
    expect(readFileSync(marker, "utf8")).toBe(future);
  });
});
