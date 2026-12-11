import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { TrustedOriginStore } from "./trustedOrigins";

/**
 * The ask for a trusted-address setting: this computer keeps the list, it
 * starts empty, and what a person added or removed holds across a restart.
 */
const file = () => join(scratchDir("trusted-origins"), "trusted-origins.json");

describe("TrustedOriginStore", () => {
  it("starts empty and keeps what was added and removed across a restart", () => {
    const path = file();
    const first = new TrustedOriginStore(path);
    expect(first.current()).toEqual([]);
    const told: string[][] = [];
    first.subscribe((origins) => told.push(origins));

    first.add("http://deck.example.test:8473/picks.html");
    first.add("http://deck.example.test:8473");
    first.add("http://wiki.example.test");
    expect(first.add("http://*.example.test")).toEqual({ ok: false });
    first.remove("http://wiki.example.test");

    expect(told).toEqual([
      ["http://deck.example.test:8473"],
      ["http://deck.example.test:8473", "http://wiki.example.test"],
      ["http://deck.example.test:8473"],
    ]);
    expect(new TrustedOriginStore(path).current()).toEqual(["http://deck.example.test:8473"]);
  });

  it("trusts nothing from a file it cannot read, and only whole origins from one it can", () => {
    const path = file();
    writeFileSync(path, "{ not json");
    expect(new TrustedOriginStore(path).current()).toEqual([]);

    writeFileSync(
      path,
      JSON.stringify([
        "http://*.example.test",
        "http://deck.example.test:8473/picks.html",
        "https://deck.example.test",
        "http://wiki.example.test",
      ]),
    );
    const store = new TrustedOriginStore(path);
    expect(store.current()).toEqual(["http://wiki.example.test"]);
    // Reading changes nothing on disk; only a person's change writes.
    expect(readFileSync(path, "utf8")).toContain("*.example.test");
  });
});
