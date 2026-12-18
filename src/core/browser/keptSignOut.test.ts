import { describe, expect, it } from "vitest";
import { FakeJar } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostCookie } from "../host";
import { inEveryKept, signOutOfKept } from "./keptSignOut";

/**
 * Settings' Remove signs each kept profile out of a site (docs/task-browser.md,
 * "Signed-in sites"): a browser that will not remove a cookie leaves the
 * site's page storage cleared all the same, every other engine still signs
 * out, and Remove hears that it failed, never that it signed out.
 */

/** A bank's session cookie, as its sign-in left it in a kept profile. */
const SESSION: HostCookie = {
  name: "bank_session",
  value: "session-1",
  domain: ".bank.example",
  hostOnly: false,
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "lax",
};

const bank = (cookies: readonly HostCookie[]) =>
  cookies.filter((cookie) => cookie.domain === ".bank.example");

describe("a kept profile signing out of a site", () => {
  it("clears the site's page storage and then fails when its browser will not remove the cookie", async () => {
    const jar = new FakeJar();
    jar.cookies = [{ ...SESSION }];
    jar.refuseRemove = true;
    const cleared: string[] = [];
    await expect(
      signOutOfKept(jar, bank, async () => {
        cleared.push("https://online.bank.example");
      }),
    ).rejects.toThrow("the kept profile kept a cookie");
    expect(cleared).toEqual(["https://online.bank.example"]);
    expect(jar.cookies).toEqual([SESSION]);
  });

  it("clears the site's page storage and then fails when the profile's jar cannot be read", async () => {
    const jar = new FakeJar();
    jar.cookies = [{ ...SESSION }];
    jar.all = async () => {
      throw new Error("the cookie store is locked");
    };
    const cleared: string[] = [];
    await expect(
      signOutOfKept(jar, bank, async () => {
        cleared.push("https://online.bank.example");
      }),
    ).rejects.toThrow("the cookie store is locked");
    expect(cleared).toEqual(["https://online.bank.example"]);
    expect(jar.cookies).toEqual([SESSION]);
  });

  it("signs out when its browser removes the cookie", async () => {
    const jar = new FakeJar();
    jar.cookies = [{ ...SESSION }];
    const cleared: string[] = [];
    await signOutOfKept(jar, bank, async () => {
      cleared.push("https://online.bank.example");
    });
    expect(cleared).toEqual(["https://online.bank.example"]);
    expect(jar.cookies).toEqual([]);
  });

  it("signs every engine's kept profile out after one fails, then fails with that first failure", async () => {
    const ran: string[] = [];
    await expect(
      inEveryKept([
        async () => {
          ran.push("built-in");
          throw new Error("the kept profile kept a cookie");
        },
        async () => {
          ran.push("chrome");
          throw new Error("Chrome did not answer");
        },
        async () => {
          ran.push("edge");
        },
      ]),
    ).rejects.toThrow("the kept profile kept a cookie");
    expect(ran).toEqual(["built-in", "chrome", "edge"]);
  });
});
