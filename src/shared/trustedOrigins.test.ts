import { describe, expect, it } from "vitest";
import { trustedOriginOf } from "./trustedOrigins";

/**
 * The ask for a trusted-address setting: an entry is one exact http origin,
 * with no wildcard, suffix, user name or password.
 */
describe("trustedOriginOf", () => {
  it("keeps the origin of a pasted address: scheme, hostname and port", () => {
    expect(trustedOriginOf(" http://Deck.Example.test:8473/picks.html?board=Demo#top ")).toBe(
      "http://deck.example.test:8473",
    );
    expect(trustedOriginOf("http://deck.example.test:80/")).toBe("http://deck.example.test");
  });

  it.each([
    "deck.example.test:8473",
    "https://deck.example.test:8473",
    "ftp://deck.example.test",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "http://*.example.test",
    "http://.example.test",
    "http://someone@deck.example.test:8473",
    "http://someone:secret@deck.example.test:8473",
    "not an address",
    "",
  ])("names no origin in %j", (entry) => {
    expect(trustedOriginOf(entry)).toBeNull();
  });
});
