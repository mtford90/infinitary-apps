import { existsSync, writeFileSync } from "node:fs";
import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, flush, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostBrowserEngine, HostCookie, HostTaskBrowser } from "../host";
import { LAUNCH_GRACE_MS } from "./launchedBrowsers";
import { KEEP_READ_MS } from "./savedSignInGrants";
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

/** The sign-in page's own cookie, which no other name under the bank's gets. */
const LOGIN: HostCookie = {
  name: "login_token",
  value: "token-1",
  domain: "login.bank.example",
  hostOnly: true,
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "lax",
};

/** A cookie another site's page left in the same browser: none of the bank's sign-in. */
const ELSEWHERE: HostCookie = {
  name: "reader",
  value: "news-1",
  domain: ".news.example",
  hostOnly: false,
  path: "/",
  secure: true,
  httpOnly: false,
  sameSite: "no_restriction",
};

function onThisComputer(
  options: {
    max?: number;
    disabled?: () => boolean;
    chooseSave?: HostTaskBrowser["chooseSave"];
    engine?: HostBrowserEngine;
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
  const release = h.browsers.holdLaunched(taskId, () => undefined) ?? (() => undefined);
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
    const before = page.effects.length;
    expect(
      await h.browsers.captainInput("t1", { kind: "open", url: "online.bank.example" }),
    ).toEqual({ ok: true });
    expect(
      await h.browsers.captainInput("t1", { kind: "open", url: "10.0.0.2/admin" }),
    ).toMatchObject({ ok: false });
    expect(page.effects.slice(before).filter((effect) => effect.startsWith("load "))).toEqual([
      "load https://online.bank.example/",
    ]);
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
        return async (file) => {
          if (file) await copyFile(file, chosen);
        };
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
    target.done({ state: "completed", bytes: 4 });
    await expect.poll(() => existsSync(target.path)).toBe(false);
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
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

  it("tells the captain's save a download failed, and saves nothing still running at Close", async () => {
    const given: (string | undefined)[] = [];
    const h = onThisComputer({
      chooseSave: async () => async (file) => {
        given.push(file);
      },
    });
    const { page } = await launched(h);
    const failed = page.opened.onDownload({ url: `${ACCOUNT}/a.pdf`, name: "a.pdf", bytes: 4 });
    const cut = page.opened.onDownload({ url: `${ACCOUNT}/b.pdf`, name: "b.pdf", bytes: 4 });
    const late = page.opened.onDownload({ url: `${ACCOUNT}/c.pdf`, name: "c.pdf", bytes: 4 });
    if (!failed || !cut || !late) throw new Error("the download was refused");
    for (const one of [failed, cut, late]) writeFileSync(one.path, "%P");
    failed.done({ state: "interrupted", bytes: 2 });
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    // One finishes in the moment between Close and its page closing; the host cancels the other.
    late.done({ state: "completed", bytes: 4 });
    cut.done({ state: "cancelled", bytes: 2 });
    await expect.poll(() => [failed, cut, late].some((one) => existsSync(one.path))).toBe(false);
    expect(given).toEqual([undefined]);
  });

  it("deletes what a failed or cut-short download fetched at once, its save sheet still open", async () => {
    const answers: ((save: (file: string | undefined) => Promise<void>) => void)[] = [];
    const given: (string | undefined)[] = [];
    const h = onThisComputer({
      chooseSave: () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    });
    const { page } = await launched(h);
    const whole = page.opened.onDownload({ url: `${ACCOUNT}/a.pdf`, name: "a.pdf", bytes: 4 });
    const failed = page.opened.onDownload({ url: `${ACCOUNT}/b.pdf`, name: "b.pdf", bytes: 4 });
    const cut = page.opened.onDownload({ url: `${ACCOUNT}/c.pdf`, name: "c.pdf", bytes: 4 });
    if (!whole || !failed || !cut) throw new Error("the download was refused");
    for (const one of [whole, failed, cut]) writeFileSync(one.path, "%P");
    whole.done({ state: "completed", bytes: 4 });
    failed.done({ state: "interrupted", bytes: 2 });
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    cut.done({ state: "cancelled", bytes: 2 });
    await expect.poll(() => [failed, cut].some((one) => existsSync(one.path))).toBe(false);
    // The finished one waits for where the captain saves it.
    expect(existsSync(whole.path)).toBe(true);
    for (const answer of answers) {
      answer(async (file) => {
        given.push(file);
      });
    }
    await expect.poll(() => existsSync(whole.path)).toBe(false);
    expect(given).toEqual([whole.path, undefined]);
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
    (h.pages.at(-1) as FakePage).cookies.cookies = [{ ...SESSION }];
    h.browsers.closeAll();
    expect(h.browsers.isOpen("t1")).toBe(false);
    expect(h.ended).toEqual(["t1"]);
    expect((h.pages.at(-1) as FakePage).closed).toBe(true);
    expect(h.signIns.records()).toEqual([]);
    expect(h.kept.cookies.cookies).toEqual([]);
    expect(h.notes).toEqual([]);
  });

  it("ends on Close without waiting for its kept sign-in's write, which lands after", async () => {
    const h = onThisComputer();
    const { handle, page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({ ok: true });
    page.cookies.cookies = [{ ...SESSION }];
    let land = () => {};
    const write = h.kept.cookies.set;
    h.kept.cookies.set = async (cookies) => {
      await new Promise<void>((resolve) => {
        land = resolve;
      });
      await write(cookies);
    };
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(page.closed).toBe(true);
    expect(h.browsers.isOpen("t1")).toBe(false);
    expect(h.signIns.records()).toEqual([]);
    land();
    await expect
      .poll(() => h.signIns.records())
      .toEqual([expect.objectContaining({ site: "login.bank.example" })]);
    expect(h.kept.cookies.cookies).toEqual([SESSION]);
  });

  it("leaves its window at once on Close, and ends at once if the app quits while it still reads its sign-in, carrying nothing that read answers after", async () => {
    const h = onThisComputer();
    const { handle, page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({ ok: true });
    let answer = (_cookies: HostCookie[]) => {};
    page.cookies.all = () =>
      new Promise<HostCookie[]>((resolve) => {
        answer = resolve;
      });
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await flush();
    // Its window reads it as gone, and no launch or window takes it again.
    expect(h.browsers.launchedFact("t1")).toBeUndefined();
    expect(h.browsers.launchedOpen()).toBeUndefined();
    expect(h.browsers.holdLaunched("t1", () => undefined)).toBeUndefined();
    h.browsers.closeAll();
    expect(h.ended).toEqual(["t1"]);
    expect(page.closed).toBe(true);
    // The read answers once the app stopped: nothing of it reaches the kept profile.
    answer([{ ...SESSION }]);
    await flush();
    await flush();
    expect(h.signIns.records()).toEqual([]);
    expect(h.kept.cookies.cookies).toEqual([]);
  });

  it("ends on Close once its sign-in's read passes its bound, and carries nothing that answers after", async () => {
    const h = onThisComputer();
    const { handle, page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({ ok: true });
    let answer = (_cookies: HostCookie[]) => {};
    page.cookies.all = () =>
      new Promise<HostCookie[]>((resolve) => {
        answer = resolve;
      });
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await flush();
    expect(h.ended).toEqual([]);
    expect(page.closed).toBe(false);
    h.fire(KEEP_READ_MS);
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(page.closed).toBe(true);
    expect(h.browsers.isOpen("t1")).toBe(false);
    answer([{ ...SESSION }]);
    await flush();
    await flush();
    expect(h.signIns.records()).toEqual([]);
    expect(h.kept.cookies.cookies).toEqual([]);
  });

  it("ends on Close even when keeping its sign-in fails", async () => {
    const h = onThisComputer();
    const { handle } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({ ok: true });
    (h.pages.at(-1) as FakePage).cookies.cookies = [{ ...SESSION }];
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
  /**
   * The bank's sign-in kept on this computer before, as an earlier task's
   * captain kept it, beside another site's cookie the kept profile holds.
   */
  function keptBefore(h: ReturnType<typeof onThisComputer>) {
    h.signIns.record("bank.example", { automatic: true, via: ["login.bank.example"] });
    h.kept.cookies.cookies = [{ ...SESSION }, { ...ELSEWHERE }];
  }

  /** The captain chose Keep my sign-in at the bank's sign-in page. */
  async function keeping(h: ReturnType<typeof onThisComputer>) {
    const opened = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    expect(await h.browsers.launchedSignIn("t1", opened.handle, keepShown(h))).toEqual({
      ok: true,
    });
    return opened;
  }

  // The captain's choice on INFI-70's review: isolate browsing and carry only the named sign-in.
  it("offers the kept sign-in at its site, and Use my sign-in carries only that sign-in into its own private page", async () => {
    const h = onThisComputer();
    keptBefore(h);
    const { handle, page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    // Even a site whose rule lets tasks use it without asking opens signed out.
    expect(page.cookies.cookies).toEqual([]);
    expect(h.browsers.launchedFact("t1")).toMatchObject({
      carries: true,
      offer: { site: "bank.example" },
    });
    expect(await h.browsers.launchedSignIn("t1", handle, useShown(h))).toEqual({ ok: true });
    expect(h.pages).toEqual([page]);
    expect(page.opened.kept).toBeUndefined();
    expect(page.cookies.cookies).toEqual([SESSION]);
    expect(page.effects.at(-1)).toBe("reload");
    expect(h.browsers.launchedFact("t1")).not.toHaveProperty("offer");
    // What the page does after reaches the kept profile never.
    page.cookies.cookies.push({ ...ELSEWHERE, value: "news-2" });
    await h.browsers.captainInput("t1", { kind: "open", url: "https://news.example/" });
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.kept.cookies.cookies).toEqual([SESSION, ELSEWHERE]);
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

  it("refuses Use my sign-in when the kept profile no longer holds that sign-in, carrying nothing", async () => {
    const h = onThisComputer();
    keptBefore(h);
    h.kept.cookies.cookies = [{ ...ELSEWHERE }];
    const { handle, page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    expect(await h.browsers.launchedSignIn("t1", handle, useShown(h))).toEqual({
      ok: false,
      text: "This computer keeps no sign-in at online.bank.example.",
    });
    expect(page.cookies.cookies).toEqual([]);
    expect(h.browsers.launchedFact("t1")).toMatchObject({ offer: { site: "bank.example" } });
  });

  it("carries the named site's cookies alone out to the kept profile as its page moves, and offers them to their next browser", async () => {
    const h = onThisComputer();
    const { page } = await keeping(h);
    expect(h.pages).toEqual([page]);
    expect(page.opened.kept).toBeUndefined();
    expect(h.browsers.launchedFact("t1")).toMatchObject({ keeping: "login.bank.example" });
    expect(h.signIns.records()).toEqual([]);
    // They sign in, and the bank hands the page to its accounts; another site's cookie sits beside.
    page.cookies.cookies = [{ ...SESSION }, { ...ELSEWHERE }];
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    await expect
      .poll(() => h.signIns.records())
      .toEqual([expect.objectContaining({ site: "login.bank.example" })]);
    expect(h.kept.cookies.cookies).toEqual([SESSION]);
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.kept.cookies.cookies).toEqual([SESSION]);
    expect(h.kept.store.origins.size).toBe(0);

    const next = await launched(h, "t2");
    await h.browsers.captainInput("t2", { kind: "open", url: SIGN_IN });
    expect(h.browsers.launchedFact("t2")).toMatchObject({
      offer: { site: "login.bank.example" },
    });
    expect(next.page.cookies.cookies).toEqual([]);
  });

  it("carries the named sign-in at Close wherever the page is then, with no move after it signed in", async () => {
    const h = onThisComputer();
    const { page } = await keeping(h);
    await h.browsers.captainInput("t1", { kind: "open", url: "https://news.example/" });
    // The sign-in finished in the background after the page left the bank.
    page.cookies.cookies = [{ ...SESSION }];
    expect(h.signIns.records()).toEqual([]);
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.signIns.records()).toEqual([expect.objectContaining({ site: "login.bank.example" })]);
    expect(h.kept.cookies.cookies).toEqual([SESSION]);
  });

  it("leaves a cookie another kept sign-in's site also gets as the kept profile holds it, and removes nothing", async () => {
    const h = onThisComputer();
    // The bank's statements site was kept before, with the session the bank's name shares and a cookie of its own.
    h.signIns.record("statements.bank.example", { automatic: false });
    const shared: HostCookie = { ...SESSION, value: "session-0" };
    const older: HostCookie = { ...LOGIN, name: "login_old", value: "old" };
    h.kept.cookies.cookies = [{ ...shared }, { ...older }, { ...ELSEWHERE }];
    const { page } = await keeping(h);
    page.cookies.cookies = [{ ...SESSION }, { ...LOGIN }];
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect
      .poll(() =>
        h.signIns
          .records()
          .map((record) => record.site)
          .sort(),
      )
      .toEqual(["login.bank.example", "statements.bank.example"]);
    expect(h.kept.cookies.cookies).toEqual([shared, older, ELSEWHERE, LOGIN]);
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
    expect(page.cookies.cookies).toEqual([]);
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
    expect(page.cookies.cookies).toEqual([]);
  });

  it("ends, its private context with it, when Settings removes the sign-in it used", async () => {
    const h = onThisComputer();
    keptBefore(h);
    const { handle, page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    expect(await h.browsers.launchedSignIn("t1", handle, useShown(h))).toEqual({ ok: true });
    expect(await h.browsers.removeSavedSignIn("bank.example")).toEqual({ ok: true });
    expect(h.ended).toEqual(["t1"]);
    expect(h.browsers.isOpen("t1")).toBe(false);
    expect(page.closed).toBe(true);
    expect(h.kept.cookies.cookies).toEqual([ELSEWHERE]);
    expect(h.notes).toEqual([]);
  });

  it("ends every browser that used or keeps a sign-in on Remove all, and leaves one that holds none", async () => {
    const h = onThisComputer();
    keptBefore(h);
    const used = await launched(h, "t1");
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    expect(await h.browsers.launchedSignIn("t1", used.handle, useShown(h, "t1"))).toEqual({
      ok: true,
    });
    const kept = await launched(h, "t2");
    await h.browsers.captainInput("t2", { kind: "open", url: "https://news.example/" });
    expect(await h.browsers.launchedSignIn("t2", kept.handle, keepShown(h, "t2"))).toEqual({
      ok: true,
    });
    const neither = await launched(h, "t3");
    expect(await h.browsers.removeAllSavedSignIns()).toEqual({ ok: true });
    expect(h.ended).toEqual(["t1", "t2"]);
    expect([used.page.closed, kept.page.closed, neither.page.closed]).toEqual([true, true, false]);
    expect(h.browsers.isOpen("t3")).toBe(true);
    expect(h.kept.cookies.cookies).toEqual([]);
    expect(h.signIns.records()).toEqual([]);
  });

  it("ends when Settings removes the site it keeps, carrying nothing more", async () => {
    const h = onThisComputer();
    const { page } = await keeping(h);
    page.cookies.cookies = [{ ...SESSION }];
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    await expect.poll(() => h.signIns.records()).toHaveLength(1);
    expect(await h.browsers.removeSavedSignIn("login.bank.example")).toEqual({ ok: true });
    expect(h.ended).toEqual(["t1"]);
    expect(page.closed).toBe(true);
    await flush();
    expect(h.signIns.records()).toEqual([]);
    expect(h.kept.cookies.cookies).toEqual([]);
  });

  it("lets a carry already writing to the kept profile land before Remove signs the profile out", async () => {
    const h = onThisComputer();
    const { page } = await keeping(h);
    page.cookies.cookies = [{ ...SESSION }];
    let writing = false;
    let land = () => {};
    const write = h.kept.cookies.set;
    h.kept.cookies.set = async (cookies) => {
      writing = true;
      await new Promise<void>((resolve) => {
        land = resolve;
      });
      await write(cookies);
    };
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    await expect.poll(() => writing).toBe(true);
    const removed = h.browsers.removeSavedSignIn("login.bank.example");
    await flush();
    land();
    expect(await removed).toEqual({ ok: true });
    expect(h.ended).toEqual(["t1"]);
    expect(h.kept.cookies.cookies).toEqual([]);
    expect(h.signIns.records()).toEqual([]);
  });

  it("lets a write still going after Close land before Remove signs the profile out, listing nothing after", async () => {
    const h = onThisComputer();
    const { page } = await keeping(h);
    page.cookies.cookies = [{ ...SESSION }];
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    await expect.poll(() => h.signIns.records()).toHaveLength(1);
    page.cookies.cookies.push({ ...LOGIN });
    let writing = false;
    let land = () => {};
    const write = h.kept.cookies.set;
    h.kept.cookies.set = async (cookies) => {
      writing = true;
      await new Promise<void>((resolve) => {
        land = resolve;
      });
      await write(cookies);
    };
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    await expect.poll(() => writing).toBe(true);
    const removed = h.browsers.removeSavedSignIn("login.bank.example");
    await flush();
    land();
    expect(await removed).toEqual({ ok: true });
    await flush();
    expect(h.kept.cookies.cookies).toEqual([]);
    expect(h.signIns.records()).toEqual([]);
  });

  it("offers no Use my sign-in or Keep my sign-in, and keeps nothing, where an installed browser draws its page", async () => {
    const h = onThisComputer({ engine: { kind: "chrome", version: "140.0.0.0" } });
    keptBefore(h);
    const { handle } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: ACCOUNT });
    expect(h.browsers.launchedFact("t1")).not.toHaveProperty("offer");
    expect(h.browsers.launchedFact("t1")).not.toHaveProperty("carries");
    expect(await h.browsers.launchedSignIn("t1", handle, keepShown(h))).toEqual({
      ok: false,
      text: "This computer's saved sign-ins could not be opened right now. Please try again.",
    });
    expect(h.browsers.launchedFact("t1")).not.toHaveProperty("keeping");
  });

  it("keeps nothing at Close when they chose no sign-in, even one they signed in to", async () => {
    const h = onThisComputer();
    const { page } = await launched(h);
    await h.browsers.captainInput("t1", { kind: "open", url: SIGN_IN });
    page.cookies.cookies = [{ ...SESSION }];
    expect(h.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["t1"]);
    expect(h.signIns.records()).toEqual([]);
    expect(h.kept.cookies.cookies).toEqual([]);
  });
});
