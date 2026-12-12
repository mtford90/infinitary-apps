import { existsSync, writeFileSync } from "node:fs";
import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, flush, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostCookie, HostTaskBrowser } from "../host";
import { LAUNCH_GRACE_MS } from "./launchedBrowsers";
import { WebSignIns } from "./webSignIns";

/**
 * A browser the captain opens with Open browser, or the first mate's asked
 * launch (docs/task-browser.md, "A browser you open"), against the stand-in
 * host (tests/helpers/taskBrowserStandIn.ts). The captain's approved plan:
 * the captain holds it from before its first page, fresh with no imports, and
 * no crewmate, first mate, record or Point at reads it; Hide keeps it, Close
 * or the window's loss ends it and its task with nothing kept but a sign-in
 * they chose to keep; it never makes room by stopping another browser.
 */

/** A bank's sign-in page and its account page, both under the bank's name. */
const SIGN_IN = "https://login.bank.example/";
const ACCOUNT = "https://online.bank.example/accounts";

/** The session cookie the bank's sign-in leaves, shared with every name under the bank's. */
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

function onThisComputer(
  options: {
    max?: number;
    disabled?: () => boolean;
    chooseSave?: HostTaskBrowser["chooseSave"];
  } = {},
) {
  const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
  return { ...harness({ signIns, now: () => 1_000, ...options }), signIns };
}

/**
 * The captain's browser, opened and watched by their window, which holds it
 * while it lives as its view's watch does (`BrowserViews`).
 */
async function launched(h: ReturnType<typeof onThisComputer>, taskId = "t1") {
  const opened = await h.browsers.launch(taskId);
  if (!opened.ok) throw new Error(opened.text);
  const unwatch = h.browsers.watch(taskId, () => undefined);
  const release = h.browsers.holdLaunched(taskId) ?? (() => undefined);
  return { handle: opened.handle, unwatch, release, page: h.pages.at(-1) as FakePage };
}

/** What the captain's view shows when they press Use my sign-in, as it sends it. */
function useShown(h: ReturnType<typeof onThisComputer>, taskId = "t1") {
  const fact = h.browsers.launchedFact(taskId);
  if (fact?.state !== "open" || !fact.offer) throw new Error("no sign-in offered");
  return {
    choice: "use" as const,
    page: fact.site,
    site: fact.offer.site,
    savedAt: fact.offer.savedAt,
  };
}

/** What the captain's view shows when they press Keep my sign-in. */
function keepShown(h: ReturnType<typeof onThisComputer>, taskId = "t1") {
  const fact = h.browsers.launchedFact(taskId);
  if (fact?.state !== "open") throw new Error("no page");
  return { choice: "keep" as const, page: fact.site };
}

const MOVED =
  "The page moved before your choice reached it. Choose again for the page it is on now.";

describe("a browser the captain opens is theirs alone from its first page", () => {
  it("opens a blank page in a fresh context that the captain holds, read only by their window", async () => {
    const h = onThisComputer();
    const opened = await h.browsers.launch("t1");
    expect(opened).toEqual({ ok: true, handle: { session: h.browsers.session, generation: 1 } });
    const page = h.pages[0] as FakePage;
    // A fresh empty context: no kept profile, so nothing imported or signed in.
    expect(page.opened.kept).toBeUndefined();
    expect(h.browsers.launchedFact("t1")).toMatchObject({
      state: "open",
      control: "captain",
      url: "about:blank",
    });
    // The task's own fact, which its record, the first mate and a view read, holds nothing.
    expect(h.browsers.fact("t1")).toBeUndefined();
    expect(h.browsers.launchedOpen()).toBe("t1");
  });

  it("opens the address the captain types under the usual address rules, and tells the record none of it", async () => {
    const h = onThisComputer();
    const { page } = await launched(h);
    expect(
      await h.browsers.captainInput("t1", { kind: "open", url: "online.bank.example" }),
    ).toEqual({ ok: true });
    expect(page.effects.at(-1)).toBe("load https://online.bank.example/");
    expect(
      await h.browsers.captainInput("t1", { kind: "open", url: "10.0.0.2/admin" }),
    ).toMatchObject({ ok: false });
    expect(h.browsers.launchedFact("t1")).toMatchObject({ site: "online.bank.example" });
    expect(h.notes).toEqual([]);
  });

  it("refuses every crewmate tool, Point at and a help request on it", async () => {
    const h = onThisComputer();
    const { page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    const loads = page.effects.length;
    const crewmate = h.browsers.forTask("t1");
    expect((await crewmate.inspect({})).text).toBe(
      "This task's browser is the captain's own: no crewmate or first mate can read or drive it.",
    );
    expect((await crewmate.navigate({ url: "https://example.com/" })).text).toBe(
      "This task's browser is the captain's own: no crewmate or first mate can read or drive it.",
    );
    expect(page.effects).toHaveLength(loads);
    expect(await h.browsers.places("t1")).toEqual({ ok: false });
    expect(
      await h.browsers.requestHelp("t1", {
        site: "online.bank.example",
        reason: "The statement needs your sign-in",
        after: "read the statement",
      }),
    ).toMatchObject({ ok: false });
    expect(h.notes).toEqual([]);
  });

  it("saves a download only where the captain chooses, outside every task's folder, and keeps it after Close", async () => {
    const chosen = join(scratchDir("infinitary-own-save-"), "statement.pdf");
    const asked: string[] = [];
    const h = onThisComputer({
      chooseSave: async (name) => {
        asked.push(name);
        return (file) => copyFile(file, chosen);
      },
    });
    const { page } = await launched(h);
    const target = page.opened.onDownload({
      url: `${ACCOUNT}/statement.pdf`,
      name: "statement.pdf",
      bytes: 4,
    });
    if (!target) throw new Error("the download was refused");
    expect(asked).toEqual(["statement.pdf"]);
    expect(target.path.startsWith(h.evidence)).toBe(false);
    writeFileSync(target.path, "%PDF");
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    target.done({ state: "completed", bytes: 4 });
    await expect.poll(() => existsSync(target.path)).toBe(false);
    expect(await readFile(chosen, "utf8")).toBe("%PDF");
    expect(existsSync(join(h.evidence, "t1"))).toBe(false);
    expect(h.notes).toEqual([]);
  });

  it("saves nothing when the captain cancels the save sheet, and deletes what it fetched", async () => {
    const h = onThisComputer({ chooseSave: async () => undefined });
    const { page } = await launched(h);
    const target = page.opened.onDownload({ url: `${ACCOUNT}/x.pdf`, name: "x.pdf", bytes: 4 });
    if (!target) throw new Error("the download was refused");
    writeFileSync(target.path, "%PDF");
    target.done({ state: "completed", bytes: 4 });
    await expect.poll(() => existsSync(target.path)).toBe(false);
    expect(existsSync(join(h.evidence, "t1"))).toBe(false);
  });

  it("refuses a download where this computer has no save sheet", async () => {
    const h = onThisComputer();
    const { page } = await launched(h);
    expect(
      page.opened.onDownload({ url: `${ACCOUNT}/statement.pdf`, name: "statement.pdf", bytes: 4 }),
    ).toBeUndefined();
  });
});

describe("a browser the captain opens ends with its window or their Close", () => {
  it("stays while its window holds it, hidden or shown, and ends on Close with nothing told or kept", async () => {
    const h = onThisComputer();
    const { page, unwatch } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    expect(page.watcher).toBeDefined();
    // Hide ends the view's watch, and with it the pictures, but not the window's hold.
    unwatch();
    expect(page.watcher).toBeUndefined();
    h.fire(LAUNCH_GRACE_MS);
    await flush();
    expect(h.ended).toEqual([]);
    expect(h.browsers.isOpen("t1")).toBe(true);
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.browsers.isOpen("t1")).toBe(false);
    expect(page.closed).toBe(true);
    // No stopped fact to Open again, no note, no sign-in kept.
    expect(h.browsers.fact("t1")).toBeUndefined();
    expect(h.browsers.launchedFact("t1")).toBeUndefined();
    expect(h.notes).toEqual([]);
    expect(h.signIns.records()).toEqual([]);
    expect(h.browsers.launchedOpen()).toBeUndefined();
  });

  it("ends when no window watches it within its grace, and when its window is lost", async () => {
    const h = onThisComputer();
    expect((await h.browsers.launch("t1")).ok).toBe(true);
    h.fire(LAUNCH_GRACE_MS);
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.browsers.isOpen("t1")).toBe(false);

    const { unwatch, release } = await launched(h, "t2");
    unwatch();
    release();
    expect(h.browsers.isOpen("t2")).toBe(true);
    h.fire(LAUNCH_GRACE_MS);
    await expect.poll(() => h.ended).toEqual(["t1", "t2"]);
    expect(h.browsers.isOpen("t2")).toBe(false);
  });

  it("keeps running when its window watches again within the grace, as a window that loads again does", async () => {
    const h = onThisComputer();
    const { unwatch, release } = await launched(h);
    unwatch();
    release();
    h.browsers.watch("t1", () => undefined);
    h.fire(LAUNCH_GRACE_MS);
    await flush();
    expect(h.browsers.isOpen("t1")).toBe(true);
    expect(h.ended).toEqual([]);
  });

  it("ends with its task when its page crashes, reopening nothing", async () => {
    const h = onThisComputer();
    const { page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    page.opened.onGone("crashed");
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.browsers.isOpen("t1")).toBe(false);
    expect(h.browsers.fact("t1")).toBeUndefined();
    expect(h.pages).toHaveLength(1);
    expect(h.notes).toEqual([]);
  });

  it("ends when its task closes, as Close does", async () => {
    const h = onThisComputer();
    await launched(h);
    h.browsers.closeTask("t1");
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.browsers.isOpen("t1")).toBe(false);
    expect(h.notes).toEqual([]);
  });

  it("ends at once when the app quits or its home stops, keeping no sign-in it was still keeping", async () => {
    const h = onThisComputer();
    const { handle } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({ ok: true });
    h.kept.cookies.cookies = [{ ...SESSION }];
    h.browsers.closeAll();
    expect(h.browsers.isOpen("t1")).toBe(false);
    expect(h.ended).toEqual(["t1"]);
    expect((h.pages.at(-1) as FakePage).closed).toBe(true);
    expect(h.signIns.records()).toEqual([]);
    expect(h.notes).toEqual([]);
  });

  it("ends on Close even when keeping its sign-in fails", async () => {
    const h = onThisComputer();
    const { handle } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({ ok: true });
    h.kept.cookies.cookies = [{ ...SESSION }];
    h.signIns.record = () => {
      throw new Error("the disk is full");
    };
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.browsers.isOpen("t1")).toBe(false);
    expect((h.pages.at(-1) as FakePage).closed).toBe(true);
  });
});

describe("a browser the captain opens respects the computer's limit and policy", () => {
  it("refuses past the limit in words, stopping no other browser", async () => {
    const h = onThisComputer({ max: 1 });
    await h.browsers.forTask("t9").navigate({ url: "https://example.com/" });
    expect(h.browsers.launchRefusal()).toBe(
      "This computer already runs as many task browsers as it can. Stop one, then open a browser again.",
    );
    expect(await h.browsers.launch("t1")).toEqual({
      ok: false,
      text: "This computer already runs as many task browsers as it can. Stop one, then open a browser again.",
    });
    expect(h.browsers.isOpen("t9")).toBe(true);
    expect(h.browsers.isOpen("t1")).toBe(false);
  });

  it("refuses while the policy turns task browsers off, and ends when it turns them off", async () => {
    let off = true;
    const h = onThisComputer({ disabled: () => off });
    const refused = await h.browsers.launch("t1");
    expect(refused.ok).toBe(false);
    expect(h.pages).toHaveLength(0);
    off = false;
    await launched(h, "t2");
    off = true;
    h.browsers.policyChanged();
    await expect.poll(() => h.ended).toEqual(["t2"]);
    expect(h.browsers.isOpen("t2")).toBe(false);
  });
});

describe("a browser the captain opens uses or keeps a sign-in only when they choose", () => {
  /** The bank's sign-in kept on this computer before, as an earlier task's captain kept it. */
  function keptBefore(h: ReturnType<typeof onThisComputer>) {
    h.signIns.record("bank.example", { automatic: true, via: ["login.bank.example"] });
    h.kept.cookies.cookies = [{ ...SESSION }];
  }

  it("offers the kept sign-in at its site without using it, and uses it only on Use my sign-in", async () => {
    const h = onThisComputer();
    keptBefore(h);
    const { handle, page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    // Even a site whose rule lets tasks use it without asking opens signed out.
    expect(page.opened.kept).toBeUndefined();
    expect(h.browsers.launchedFact("t1")).toMatchObject({ offer: { site: "bank.example" } });
    expect(await h.browsers.launchedSignIn("t1", handle, useShown(h))).toEqual({ ok: true });
    const signedIn = h.pages.at(-1) as FakePage;
    expect(signedIn).not.toBe(page);
    expect(signedIn.opened.kept).toBe(true);
    expect(signedIn.effects.at(-1)).toBe(`load ${ACCOUNT}`);
    expect(h.browsers.launchedFact("t1")).toMatchObject({ kept: true });
    expect(h.browsers.launchedFact("t1")).not.toHaveProperty("offer");
    // Another site opens signed out, in an empty context again.
    await h.browsers.captainInput("t1", { kind: "open", url: "https://example.com/" });
    await expect.poll(() => (h.pages.at(-1) as FakePage).opened.kept).toBeUndefined();
  });

  it("offers nothing where this computer keeps no sign-in, and Use my sign-in says so", async () => {
    const h = onThisComputer();
    const { handle } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    expect(h.browsers.launchedFact("t1")).not.toHaveProperty("offer");
    expect(
      await h.browsers.launchedSignIn("t1", handle, {
        choice: "use",
        page: "online.bank.example",
        site: "bank.example",
        savedAt: 1_000,
      }),
    ).toEqual({
      ok: false,
      text: "This computer keeps no sign-in at online.bank.example.",
    });
  });

  it("keeps the site Keep my sign-in named once its page signs in, and offers it to their next browser", async () => {
    const h = onThisComputer();
    const { handle } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({ ok: true });
    const keeping = h.pages.at(-1) as FakePage;
    expect(keeping.opened.kept).toBe(true);
    expect(h.browsers.launchedFact("t1")).toMatchObject({ keeping: "login.bank.example" });
    expect(h.signIns.records()).toEqual([]);
    // They sign in: the bank leaves its session and hands the page to the account, another name.
    h.kept.cookies.cookies = [{ ...SESSION }];
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    await expect
      .poll(() => h.signIns.records())
      .toEqual([
        expect.objectContaining({ site: "login.bank.example", via: ["online.bank.example"] }),
      ]);
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.signIns.records()).toHaveLength(1);

    await launched(h, "t2");
    await h.browsers.captainInput("t2", { kind: "open", url: ACCOUNT });
    expect(h.browsers.launchedFact("t2")).toMatchObject({
      offer: { site: "login.bank.example" },
    });
    expect((h.pages.at(-1) as FakePage).opened.kept).toBeUndefined();
  });

  it("keeps a sign-in its page holds when Close comes before any move", async () => {
    const h = onThisComputer();
    const { handle } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({ ok: true });
    h.kept.cookies.cookies = [{ ...SESSION }];
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.signIns.records()).toEqual([expect.objectContaining({ site: "login.bank.example" })]);
  });

  it("refuses a sign-in choice that reaches the page after it moved to another site, touching nothing", async () => {
    const h = onThisComputer();
    keptBefore(h);
    const { handle, page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    const use = useShown(h);
    const keep = keepShown(h);
    await h.browsers.captainInput("t1", { kind: "open", url: "https://example.com/" });
    expect(await h.browsers.launchedSignIn("t1", handle, use)).toEqual({ ok: false, text: MOVED });
    expect(await h.browsers.launchedSignIn("t1", handle, keep)).toEqual({ ok: false, text: MOVED });
    expect(h.pages).toEqual([page]);
    expect(h.browsers.launchedFact("t1")).not.toHaveProperty("keeping");
  });

  it("refuses Use my sign-in for a kept sign-in that changed since the view offered it", async () => {
    const h = onThisComputer();
    keptBefore(h);
    const { handle, page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    const use = useShown(h);
    expect(
      await h.browsers.launchedSignIn("t1", handle, { ...use, savedAt: use.savedAt - 1 }),
    ).toEqual({ ok: false, text: MOVED });
    expect(h.pages).toEqual([page]);
  });

  it("keeps only the named site and where it hands the sign-in over, leaving other sites fresh", async () => {
    const h = onThisComputer();
    const { handle } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({ ok: true });
    h.kept.cookies.cookies = [{ ...SESSION }];
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    await expect
      .poll(() => h.signIns.records().map((record) => record.via))
      .toEqual([["online.bank.example"]]);
    expect((h.pages.at(-1) as FakePage).opened.kept).toBe(true);
    // An unrelated site leaves the kept profile and joins nothing kept.
    await h.browsers.captainInput("t1", { kind: "open", url: "https://news.example/" });
    await expect.poll(() => (h.pages.at(-1) as FakePage).opened.kept).toBeUndefined();
    expect((h.pages.at(-1) as FakePage).url()).toBe("https://news.example/");
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.signIns.records()).toEqual([
      expect.objectContaining({ site: "login.bank.example", via: ["online.bank.example"] }),
    ]);
  });

  it("brings the page back into the kept profile when it returns to the kept site", async () => {
    const h = onThisComputer();
    const { handle } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({ ok: true });
    h.kept.cookies.cookies = [{ ...SESSION }];
    await h.browsers.captainInput("t1", { kind: "open", url: "https://news.example/" });
    await expect.poll(() => (h.pages.at(-1) as FakePage).opened.kept).toBeUndefined();
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    await expect.poll(() => (h.pages.at(-1) as FakePage).opened.kept).toBe(true);
    expect((h.pages.at(-1) as FakePage).url()).toBe(SIGN_IN);
  });

  it("stops keeping at once when Settings removes the site while the browser is open, and keeps it again never", async () => {
    const h = onThisComputer();
    const { handle } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({ ok: true });
    h.kept.cookies.cookies = [{ ...SESSION }];
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    await expect.poll(() => h.signIns.records()).toHaveLength(1);
    expect(await h.browsers.removeSavedSignIn("login.bank.example")).toEqual({ ok: true });
    await expect.poll(() => (h.pages.at(-1) as FakePage).opened.kept).toBeUndefined();
    expect(h.browsers.launchedFact("t1")).not.toHaveProperty("keeping");
    // The site signs in again in the fresh page; neither a move nor Close lists it.
    h.kept.cookies.cookies = [{ ...SESSION }];
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect((h.pages.at(-1) as FakePage).opened.kept).toBeUndefined();
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.signIns.records()).toEqual([]);
  });

  it("keeps nothing at Close when they chose no sign-in, even one they signed in to", async () => {
    const h = onThisComputer();
    await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    h.kept.cookies.cookies = [{ ...SESSION }];
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.signIns.records()).toEqual([]);
  });
});
