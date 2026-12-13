import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { trustedOriginOf } from "./trustedOrigins";

/**
 * The ask for a trusted-address setting: an entry is one exact http origin,
 * with no wildcard, suffix, user name or password. The cases are typed once
 * in the phone kit's fixture, which the phone's own list replays
 * (`PhoneBrowserSourceTests`; docs/ios.md, "A task's page on the phone").
 */
const fixture = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "../../ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/TrustedOrigins.json",
    ),
    "utf8",
  ),
) as { cases: { entry: string; origin: string | null }[] };

describe("trustedOriginOf", () => {
  it.each(fixture.cases)("names $origin in $entry", ({ entry, origin }) => {
    expect(trustedOriginOf(entry)).toBe(origin);
  });
});
