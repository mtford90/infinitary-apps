import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { NOTICE_ACCEPTED } from "@shared/integrations";
import { afterEach, describe, expect, it } from "vitest";
import { type GoogleStandIn, STAND_IN_ACCOUNT } from "../../../../../tests/helpers/googleStandIn";
import { googleWorld, probeArrived } from "../../../../../tests/helpers/googleWorld";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import type { IntegrationsService } from "../..";
import { GoogleSignInStore } from "./store";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

/** One Google account signed in through the service, over a stand-in Google and real Secrets. */
async function signedIn() {
  const world = await googleWorld(cleanup);
  await world.integrations.signIn("google", NOTICE_ACCEPTED);
  await probeArrived(world);
  allowIntegrationReads(world.integrations);
  return world;
}

/**
 * The fork's ask: "add multiple google accounts (e.g. personal + work)".
 * Each account is a row of its own, signed in on its own and named by its
 * address, while the account connected first keeps its row, id and name
 * (docs/integrations.md, "Several Google accounts").
 */
describe("several Google accounts", () => {
  const WORK = "ada@studio-park.com";
  const WORK_ROW = `Google (${WORK})`;
  const search = (integrations: IntegrationsService, name: string) =>
    integrations
      .forTask("task-1")
      .call(name, "search_mail", { max: 1 }, undefined, "To perform the task’s requested action.");
  /** The account each Gmail call so far was made as, in order. */
  const callers = (google: GoogleStandIn) =>
    google.calls("gmail").map((call) => google.accountOf(call.authorization));

  async function twoAccounts() {
    const world = await signedIn();
    world.google.knobs.account = WORK;
    const added = await world.integrations.signIn("google", NOTICE_ACCEPTED, { another: true });
    allowIntegrationReads(world.integrations);
    return { ...world, added };
  }

  it("signs a second account in as a row of its own named for its address, leaving the first as it was", async () => {
    const { google, dir, keys, integrations, added } = await twoAccounts();

    expect(added.id).toBe("google-2");
    expect(integrations.view().integrations).toEqual([
      expect.objectContaining({
        id: "google",
        name: "Google",
        account: STAND_IN_ACCOUNT,
        health: "ok",
      }),
      expect.objectContaining({ id: "google-2", name: WORK_ROW, account: WORK, health: "ok" }),
    ]);
    expect(new GoogleSignInStore(dir).read()?.account).toBe(STAND_IN_ACCOUNT);
    expect(statSync(join(dir, "google-2.json")).mode & 0o777).toBe(0o600);
    expect(await keys.entries()).toEqual([
      expect.objectContaining({ label: "Google sign-in", discoverable: false }),
      expect.objectContaining({ label: "Google sign-in", discoverable: false }),
    ]);

    // An agent picks the account by its row's name, and each call goes as that account.
    const before = callers(google).length;
    expect((await search(integrations, WORK_ROW)).refused).toBeUndefined();
    expect((await search(integrations, "Google")).refused).toBeUndefined();
    expect(callers(google).slice(before)).toEqual([WORK, STAND_IN_ACCOUNT]);
  });

  it("refuses a second row for an account already connected, and leaves its sign-in working", async () => {
    const { google, keys, integrations } = await signedIn();
    const revokedBefore = google.revoked.length;

    await expect(integrations.signIn("google", NOTICE_ACCEPTED, { another: true })).rejects.toThrow(
      `${STAND_IN_ACCOUNT} is already connected in Settings → Integrations. Sign in with another Google account to add one.`,
    );

    expect(integrations.view().integrations.map((row) => row.id)).toEqual(["google"]);
    // Google's revoke would end the account's whole grant, the connected row's too.
    expect(google.revoked).toHaveLength(revokedBefore);
    expect(await keys.entries()).toHaveLength(1);
    expect((await search(integrations, "Google")).refused).toBeUndefined();
  });

  it("removes one account, telling Google to forget only its sign-in, while the other keeps working", async () => {
    const { google, dir, keys, integrations } = await twoAccounts();
    const kept = google.issued();

    const view = await integrations.remove("google-2");

    expect(view.integrations.map((row) => [row.id, row.account])).toEqual([
      ["google", STAND_IN_ACCOUNT],
    ]);
    expect(google.revoked).toHaveLength(1);
    expect(google.accountOf(google.revoked[0])).toBeUndefined();
    expect(existsSync(join(dir, "google-2.json"))).toBe(false);
    expect(existsSync(join(dir, "google.json"))).toBe(true);
    expect(await keys.entries()).toHaveLength(1);
    expect(google.issued().length).toBeLessThan(kept.length);
    const before = callers(google).length;
    expect((await search(integrations, "Google")).refused).toBeUndefined();
    expect(callers(google).slice(before)).toEqual([STAND_IN_ACCOUNT]);
    expect((await search(integrations, WORK_ROW)).refused).toBeDefined();
  });

  it("signs in again on the row it is asked for, never on another account's", async () => {
    const { google, integrations } = await twoAccounts();
    google.knobs.account = "ada.park.new@gmail.com";

    await integrations.signIn("google", NOTICE_ACCEPTED, { id: "google-2" });

    expect(integrations.view().integrations.map((row) => [row.id, row.name, row.account])).toEqual([
      ["google", "Google", STAND_IN_ACCOUNT],
      ["google-2", "Google (ada.park.new@gmail.com)", "ada.park.new@gmail.com"],
    ]);
    await expect(
      integrations.signIn("google", NOTICE_ACCEPTED, { id: "google-5" }),
    ).rejects.toThrow('No integration named "google-5"');
  });

  it("gives an account added later the first free row, the first account's when it was removed", async () => {
    const { google, integrations } = await twoAccounts();
    google.knobs.account = "ada@third-studio.com";
    expect((await integrations.signIn("google", NOTICE_ACCEPTED, { another: true })).id).toBe(
      "google-3",
    );

    await integrations.remove("google");
    await integrations.remove("google-2");
    google.knobs.account = "ada@fourth-studio.com";
    expect((await integrations.signIn("google", NOTICE_ACCEPTED, { another: true })).id).toBe(
      "google",
    );
    google.knobs.account = "ada@fifth-studio.com";
    expect((await integrations.signIn("google", NOTICE_ACCEPTED, { another: true })).id).toBe(
      "google-2",
    );
    expect(integrations.view().integrations.map((row) => [row.id, row.name])).toEqual([
      ["google", "Google"],
      ["google-2", "Google (ada@fifth-studio.com)"],
      ["google-3", "Google (ada@third-studio.com)"],
    ]);
  });
});
