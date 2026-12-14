import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import type { BrowserGive, TaskBrowserHandle } from "@shared/taskBrowser";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type FakePage,
  flush,
  harness,
  openPopup,
} from "../../../tests/helpers/taskBrowserStandIn";
import type { HostCookie } from "../host";
import { HomeBrowsers, PlacedBrowsers } from "../placed/placedBrowsers";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { BrowserGifts, type BrowserGiven } from "./browserGifts";
import { GIVEN_NOTICE, LAUNCHED_REFUSAL } from "./launchedBrowsers";
import { PrivateSites } from "./privateSites";
import { WebSignIns } from "./webSignIns";

/**
 * Give to crewmate on a browser the captain opened (docs/task-browser.md,
 * "Giving a page to a crewmate"), over a real task record and the stand-in
 * host (tests/helpers/taskBrowserStandIn.ts). The task's goal: the
 * captain's confirmation binds the recipient, the task, the site and the
 * browser's current handle, and starts or wakes one crewmate once; the page
 * itself goes only from a plain visit in its fresh context, and otherwise it
 * stays private while a crewmate gets a clean page at an address the captain
 * confirmed; nothing of the private page reaches the record.
 */

/** A shop's order page, and a sign-in link to it whose token only the captain's page may hold. */
const ORDERS = "https://shop.example/orders";
const TOKEN = "tok-58213";
const PRIVATE_ADDRESS = `${ORDERS}?session=${TOKEN}#latest`;
/** The page's title, which names the captain and must never reach the record. */
const PAGE_TITLE = "Order 4471 for Robin Ash";
const WORDS = "Find when order 4471 ships and tell me.";
/** The session cookie a shop's sign-in sets, as a redirect may on its way to the bare order page. */
const SESSION: HostCookie = {
  name: "session",
  value: TOKEN,
  domain: "shop.example",
  hostOnly: true,
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "lax",
};

function setup() {
  // The app's built-in engine can always use or keep a kept sign-in (`carries`), which alone never ends a plain visit.
  const signIns = new WebSignIns(scratchDir("infinitary-give-sign-ins-"), () => 1_000);
  const h = harness({ signIns, now: () => 1_000 });
  const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true, now: () => 1_000 });
  const started: string[] = [];
  const given: { taskId: string; given: BrowserGiven }[] = [];
  let ids = 0;
  // The home's browsers as the app builds them: this Mac's, and those of tasks on a computer
  // that runs work, which a task's record places there and which answer no order here.
  const there = new PlacedBrowsers({
    devices: { ask: async () => undefined, onWorkDevice: () => () => {}, version: () => undefined },
    deviceOf: (taskId) => tasks.get(taskId)?.deviceId,
    nameOf: () => "Mini",
    note: () => {},
    onChange: () => {},
    onReturned: () => {},
  });
  const home = new HomeBrowsers(
    h.browsers,
    there,
    new PrivateSites(join(scratchDir("infinitary-give-private-sites-"), "private-sites.json")),
  );
  const gifts = new BrowserGifts({
    browsers: () => home,
    tasks,
    startNow: () => async (key) => {
      started.push(key);
      return `${key} is starting.`;
    },
    given: () => async (taskId, wake) => {
      given.push({ taskId, given: wake });
    },
    newId: () => `g${++ids}`,
  });
  return { ...h, tasks, gifts, started, given };
}

/** The captain's browser on its own task, opened and watched by their window, at the shop's page. */
async function visiting(s: ReturnType<typeof setup>, address = ORDERS) {
  s.tasks.capture.fileLaunchedBrowser({ id: "t1", title: "Browser", actor: "captain" });
  const opened = await s.browsers.launch("t1");
  if (!opened.ok) throw new Error(opened.text);
  s.browsers.watch("t1", () => undefined);
  s.browsers.holdLaunched("t1", () => undefined);
  const page = s.pages.at(-1) as FakePage;
  page.pageTitle = PAGE_TITLE;
  expect(await s.browsers.captainInput("t1", { kind: "open", url: address })).toEqual({ ok: true });
  // The read of the site's data once the page loaded, which the page itself waits for.
  await flush();
  return { handle: opened.handle, page };
}

/** The confirmation the captain's view sends for the page itself, bound to the document its offer names now. */
function samePage(
  s: ReturnType<typeof setup>,
  handle: TaskBrowserHandle,
  words = WORDS,
): BrowserGive {
  const fact = s.browsers.launchedFact("t1");
  const visit = fact?.state === "open" ? fact.give?.visit : undefined;
  return { handle, site: "shop.example", words, to: { kind: "new" }, ...(visit ? { visit } : {}) };
}

/** The confirmation for a clean page at the address the captain confirmed. */
function cleanPage(
  handle: TaskBrowserHandle,
  to: BrowserGive["to"] = { kind: "new" },
  clean = ORDERS,
): BrowserGive {
  return { handle, site: "shop.example", words: WORDS, to, clean };
}

/** Everything the task record holds of a task: its row and its timeline, as text. */
function recordText(s: ReturnType<typeof setup>, taskId: string): string {
  return JSON.stringify([s.tasks.get(taskId), s.tasks.timeline(taskId)]);
}

/** The browser's task is still the captain's own browser, and nothing started. */
function stillPrivate(s: ReturnType<typeof setup>): void {
  expect(s.tasks.get("t1")).toMatchObject({ kind: "operation", status: "active" });
  expect(s.browsers.launchedFact("t1")).toMatchObject({ state: "open", control: "captain" });
  expect(s.browsers.fact("t1")).toBeUndefined();
  expect(s.started).toEqual([]);
  expect(s.given).toEqual([]);
}

describe("the page itself goes to a crewmate only after a plain visit", () => {
  it("offers nothing on the blank page, then the page itself and its clean address after a visit, while it could still use a kept sign-in", async () => {
    const s = setup();
    s.tasks.capture.fileLaunchedBrowser({ id: "t1", title: "Browser", actor: "captain" });
    await s.browsers.launch("t1");
    s.browsers.watch("t1", () => undefined);
    expect(s.browsers.launchedFact("t1")).not.toHaveProperty("give");
    await s.browsers.captainInput("t1", { kind: "open", url: ORDERS });
    await flush();
    expect(s.browsers.launchedFact("t1")).toMatchObject({
      carries: true,
      give: { same: true, clean: ORDERS },
    });
  });

  it("offers the page itself only once a read after its load found nothing the site kept", async () => {
    const s = setup();
    s.tasks.capture.fileLaunchedBrowser({ id: "t1", title: "Browser", actor: "captain" });
    await s.browsers.launch("t1");
    s.browsers.watch("t1", () => undefined);
    const page = s.pages.at(-1) as FakePage;
    let loaded: () => void = () => {};
    page.pendingSettle = new Promise<void>((resolve) => {
      loaded = resolve;
    });
    await s.browsers.captainInput("t1", { kind: "open", url: ORDERS });
    await flush();
    expect(s.browsers.launchedFact("t1")).toMatchObject({ give: { clean: ORDERS } });
    expect(s.browsers.launchedFact("t1")).not.toHaveProperty("give.same");
    page.pendingSettle = undefined;
    loaded();
    await flush();
    expect(s.browsers.launchedFact("t1")).toMatchObject({ give: { same: true, clean: ORDERS } });
  });

  it("never offers the page itself when the site kept data as it loaded", async () => {
    const s = setup();
    s.tasks.capture.fileLaunchedBrowser({ id: "t1", title: "Browser", actor: "captain" });
    const opened = await s.browsers.launch("t1");
    if (!opened.ok) throw new Error(opened.text);
    s.browsers.watch("t1", () => undefined);
    const page = s.pages.at(-1) as FakePage;
    // A sign-in redirect's session cookie, set on its way to the bare order page.
    page.cookies.cookies.push({ ...SESSION });
    await s.browsers.captainInput("t1", { kind: "open", url: ORDERS });
    await flush();
    expect(s.browsers.launchedFact("t1")).toMatchObject({ give: { clean: ORDERS } });
    expect(s.browsers.launchedFact("t1")).not.toHaveProperty("give.same");
    expect(await s.gifts.give("t1", samePage(s, opened.handle))).toEqual({
      ok: false,
      text: m.cardBrowserGiveNotPlain(),
    });
    stillPrivate(s);
  });

  it("refuses the page when it loads another document of the site while the press reads it", async () => {
    const s = setup();
    const { handle, page } = await visiting(s);
    const read = page.cookies.all;
    page.cookies.all = async () => {
      page.cookies.all = read;
      page.current = `${ORDERS}/4471`;
      page.opened.onNavigated(page.current);
      return read();
    };
    expect(await s.gifts.give("t1", samePage(s, handle))).toEqual({
      ok: false,
      text: m.cardBrowserLaunchMoved(),
    });
    stillPrivate(s);
  });

  it("refuses a confirmation for the page the offer named once the site showed another eligible page", async () => {
    const s = setup();
    const { handle, page } = await visiting(s);
    const offered = samePage(s, handle);
    page.current = `${ORDERS}/4471`;
    page.opened.onNavigated(page.current);
    await flush();
    // The page it shows now is a plain visit too, offered with a document of its own.
    const now = samePage(s, handle);
    expect(now.visit).toBeDefined();
    expect(now.visit).not.toBe(offered.visit);
    expect(await s.gifts.give("t1", offered)).toEqual({
      ok: false,
      text: m.cardBrowserLaunchMoved(),
    });
    expect(await s.gifts.give("t1", { ...offered, visit: undefined })).toEqual({
      ok: false,
      text: m.cardBrowserLaunchMoved(),
    });
    stillPrivate(s);
    expect(await s.gifts.give("t1", now)).toEqual({ ok: true, taskId: "t1" });
  });

  it("turns the browser's task into the crewmate's work and hands the browser over on a new handle", async () => {
    const s = setup();
    const { handle, page } = await visiting(s);
    const loads = page.effects.length;
    expect(await s.gifts.give("t1", samePage(s, handle))).toEqual({ ok: true, taskId: "t1" });
    const task = s.tasks.get("t1");
    expect(task).toMatchObject({ kind: "work", status: "open", title: WORDS });
    expect(task?.prompt).toContain(WORDS);
    expect(task?.prompt).toContain("shop.example");
    expect(s.started).toEqual([task?.key || "t1"]);
    // The window's own read of it is gone; the task's ordinary browser, its crewmate's now, takes its place.
    expect(s.browsers.launchedFact("t1")).toBeUndefined();
    expect(s.browsers.fact("t1")).toMatchObject({
      state: "open",
      returned: true,
      generation: handle.generation + 1,
    });
    // Absent control is the crewmate's (`taskBrowserFactSchema`).
    expect(s.browsers.fact("t1")).not.toHaveProperty("control");
    const look = await s.browsers.forTask("t1").inspect({});
    expect(look.text).not.toBe(LAUNCHED_REFUSAL);
    expect(look.text).toContain(GIVEN_NOTICE);
    // It reads the page's address as the plain visit left it, bare as after a return.
    expect(look.text).toContain(` at ${ORDERS}\n`);
    // The crewmate's first look reads the page, never sends it again.
    expect(page.effects.slice(loads).filter((effect) => /^(load|reload)/.test(effect))).toEqual([]);
    // Its handle from before is refused for the captain's Take control as for any stale view.
    expect(await s.browsers.takeControl("t1", handle)).toMatchObject({ ok: false });
    expect(s.returned).toEqual([]);
    expect(s.ended).toEqual([]);
  });

  it("writes the site and the captain's words in the record, never the page's title or address", async () => {
    const s = setup();
    const { handle } = await visiting(s);
    await s.gifts.give("t1", samePage(s, handle));
    const text = recordText(s, "t1");
    expect(text).toContain("shop.example");
    expect(text).not.toContain(PAGE_TITLE);
    expect(text).not.toContain("/orders");
  });

  it("reads the given page's site as its title, in the crewmate's reads and the task's view, until the page moves", async () => {
    const s = setup();
    const { handle, page } = await visiting(s);
    await s.gifts.give("t1", samePage(s, handle));
    // A move within the document it showed, such as a script's history entry, keeps the document,
    // its title and its address without the query that move gave it.
    page.current = `${ORDERS}?tab=shipping#latest`;
    page.opened.onNavigated(page.current, true);
    expect(s.browsers.fact("t1")).toMatchObject({ title: "shop.example", url: ORDERS });
    const look = await s.browsers.forTask("t1").inspect({});
    expect(look.text).toContain(`"shop.example" at ${ORDERS}\n`);
    expect(look.text).not.toContain(PAGE_TITLE);
    expect(s.browsers.fact("t1")).toMatchObject({ title: "shop.example" });
    expect(JSON.stringify(s.browsers.fact("t1"))).not.toContain(PAGE_TITLE);
    // A page the crewmate's browser shows next is its own, and reads the title the site gives it.
    await s.browsers.forTask("t1").navigate({ url: `${ORDERS}/4471` });
    expect(s.browsers.fact("t1")).toMatchObject({ title: PAGE_TITLE });
  });

  it("gives the given page's own title and address to the captain's window alone, until the page shows another document", async () => {
    const s = setup();
    const { handle, page } = await visiting(s);
    expect(s.browsers.ownTitle("t1")).toBeUndefined();
    await s.gifts.give("t1", samePage(s, handle));
    page.current = `${ORDERS}#shipping`;
    page.opened.onNavigated(page.current, true);
    expect(s.browsers.ownTitle("t1")).toEqual({
      page: 1,
      title: PAGE_TITLE,
      url: `${ORDERS}#shipping`,
    });
    expect(s.browsers.fact("t1")).toMatchObject({ title: "shop.example", url: ORDERS });
    page.current = `${ORDERS}/4471`;
    page.opened.onNavigated(page.current);
    expect(s.browsers.ownTitle("t1")).toBeUndefined();
  });

  it("refuses the page when a load the page started takes it to a sign-in link before it goes", async () => {
    const s = setup();
    const { handle, page } = await visiting(s);
    let loaded: () => void = () => {};
    page.pendingSettle = new Promise<void>((resolve) => {
      loaded = resolve;
    });
    const giving = s.gifts.give("t1", samePage(s, handle));
    await flush();
    page.current = PRIVATE_ADDRESS;
    page.opened.onNavigated(PRIVATE_ADDRESS);
    loaded();
    expect(await giving).toEqual({ ok: false, text: m.cardBrowserGiveNotPlain() });
    stillPrivate(s);
  });

  it("refuses the page while a load it started outlasts the wait, so an unread page never goes", async () => {
    const s = setup();
    const { handle, page } = await visiting(s);
    page.outlastsSettle = true;
    expect(await s.gifts.give("t1", samePage(s, handle))).toEqual({
      ok: false,
      text: m.cardBrowserGiveNotPlain(),
    });
    stillPrivate(s);
  });

  it("goes once for a confirmation sent twice, and refuses its handle once it went", async () => {
    const s = setup();
    const { handle } = await visiting(s);
    const request = samePage(s, handle);
    const [first, again] = await Promise.all([
      s.gifts.give("t1", request),
      s.gifts.give("t1", { ...request }),
    ]);
    expect(first).toEqual({ ok: true, taskId: "t1" });
    expect(again).toEqual(first);
    expect(await s.gifts.give("t1", { ...request })).toEqual(first);
    expect(s.started).toHaveLength(1);
    // Other words on the same handle are another confirmation, and the handle no longer holds.
    expect(await s.gifts.give("t1", { ...request, words: "Cancel order 4471." })).toEqual({
      ok: false,
      text: m.cardBrowserLaunchGone(),
    });
    expect(s.started).toHaveLength(1);
  });

  it("hands over once when two different confirmations overlap", async () => {
    const s = setup();
    const { handle } = await visiting(s);
    const results = await Promise.all([
      s.gifts.give("t1", samePage(s, handle)),
      s.gifts.give("t1", samePage(s, handle, "Cancel order 4471.")),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      { ok: false, text: m.cardBrowserLaunchGone() },
    ]);
    expect(s.started).toHaveLength(1);
    expect(s.browsers.fact("t1")).toMatchObject({ generation: handle.generation + 1 });
  });

  it("refuses a handle from before, a site the page left, and an open task as the page's recipient", async () => {
    const s = setup();
    const { handle } = await visiting(s);
    expect(
      await s.gifts.give("t1", samePage(s, { ...handle, generation: handle.generation + 7 })),
    ).toEqual({ ok: false, text: m.cardBrowserLaunchGone() });
    expect(await s.gifts.give("t1", { ...samePage(s, handle), site: "other.example" })).toEqual({
      ok: false,
      text: m.cardBrowserLaunchMoved(),
    });
    expect(
      await s.gifts.give("t1", { ...samePage(s, handle), to: { kind: "task", task: "w1" } }),
    ).toEqual({ ok: false, text: m.cardBrowserGiveSameNew() });
    stillPrivate(s);
    expect(s.browsers.launchedFact("t1")).toMatchObject({ give: { same: true } });
  });

  it("moves nothing when its task can no longer turn into work", async () => {
    const s = setup();
    const { handle } = await visiting(s);
    s.tasks.capture.closeLaunchedBrowser("t1");
    expect(await s.gifts.give("t1", samePage(s, handle))).toEqual({
      ok: false,
      text: m.cardBrowserGiveFailed(),
    });
    expect(s.browsers.launchedFact("t1")).toMatchObject({
      control: "captain",
      give: { same: true },
    });
    expect(s.browsers.fact("t1")).toBeUndefined();
    expect(s.started).toEqual([]);
  });

  it("closing the browser after the handoff ends the browser, never the crewmate's task", async () => {
    const s = setup();
    const { handle } = await visiting(s);
    await s.gifts.give("t1", samePage(s, handle));
    expect(s.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await flush();
    expect(s.ended).toEqual([]);
    expect(s.browsers.fact("t1")).toMatchObject({ state: "stopped" });
    expect(s.tasks.get("t1")).toMatchObject({ kind: "work", status: "open" });
    expect((await s.browsers.forTask("t1").inspect({})).text).toContain("stopped by the captain");
  });
});

describe("anything past a plain visit keeps the page private", () => {
  const taints: [
    name: string,
    act: (s: ReturnType<typeof setup>, page: FakePage, handle: TaskBrowserHandle) => unknown,
  ][] = [
    [
      "an address carrying a sign-in link's token",
      (s) => s.browsers.captainInput("t1", { kind: "open", url: `${ORDERS}?session=${TOKEN}` }),
    ],
    [
      "an address with a fragment",
      (s) => s.browsers.captainInput("t1", { kind: "open", url: `${ORDERS}#latest` }),
    ],
    [
      "a page that moved itself to an address with a query",
      (_s, page) => {
        page.current = `${ORDERS}?ref=mail`;
        page.opened.onNavigated(page.current);
      },
    ],
    [
      "a click on the page",
      (s) =>
        s.browsers.captainInput("t1", {
          kind: "pointer",
          type: "down",
          x: 10,
          y: 10,
          button: "left",
          clickCount: 1,
          modifiers: 0,
        }),
    ],
    [
      "a key typed in the page",
      (s) =>
        s.browsers.captainInput("t1", {
          kind: "key",
          type: "down",
          key: "a",
          code: "KeyA",
          keyCode: 65,
          modifiers: 0,
        }),
    ],
    [
      "a second website",
      (s) => s.browsers.captainInput("t1", { kind: "open", url: "https://news.example/" }),
    ],
    [
      "a form the page sent",
      (_s, page) => {
        page.formSent = true;
      },
    ],
    [
      "a host that cannot tell whether a form was sent",
      (_s, page) => {
        Object.assign(page, { sentForm: undefined });
      },
    ],
    [
      "a download",
      (_s, page) =>
        page.opened.onDownload({ url: `${ORDERS}/invoice.pdf`, name: "invoice.pdf", bytes: 4 }),
    ],
    [
      "a site's ask",
      (_s, page) => {
        void page.opened.onAsk({
          kind: "camera",
          url: ORDERS,
          ended: new Promise(() => undefined),
        });
      },
    ],
    ["another page", (_s, page) => openPopup(page, `${ORDERS}/track`)],
    [
      "a sign-in kept from it",
      (s, _page, handle) =>
        s.browsers.launchedSignIn("t1", handle, {
          choice: "keep",
          page: "shop.example",
        }),
    ],
  ];

  for (const [name, act] of taints) {
    it(`after ${name}, offers only the clean address and refuses the page itself`, async () => {
      const s = setup();
      const { handle, page } = await visiting(s);
      await act(s, page, handle);
      await flush();
      // The clean address is the current page's, wherever the visit went.
      expect(s.browsers.launchedFact("t1")).toMatchObject({
        give: { clean: expect.stringMatching(/^https:\/\/(shop|news)\.example\//) },
      });
      expect(s.browsers.launchedFact("t1")).not.toHaveProperty("give.same");
      expect(await s.gifts.give("t1", samePage(s, handle))).toEqual({
        ok: false,
        text: m.cardBrowserGiveNotPlain(),
      });
      stillPrivate(s);
    });
  }

  // What a site keeps as the page loads, such as a session a sign-in redirect set on its way to a
  // bare address, shows in no address or press; the press reads it, and an unreadable one counts.
  const kept: [name: string, keep: (page: FakePage) => void][] = [
    ["a cookie a sign-in redirect set", (page) => page.cookies.cookies.push({ ...SESSION })],
    [
      "an item in the page's storage",
      (page) => page.store.put("https://shop.example", { cart: "4471" }),
    ],
    [
      "an item in the page's session storage",
      (page) => page.sessionStore.put("https://shop.example", { step: "2" }),
    ],
    [
      "a database, cache, worker or another origin's frame",
      (page) => {
        page.keepsOtherSiteData = true;
      },
    ],
    [
      "cookies the browser cannot read",
      (page) => {
        page.cookies.all = async () => {
          throw new Error("the browser is gone");
        };
      },
    ],
    [
      "storage the browser cannot read",
      (page) => {
        page.storage.read = async () => undefined;
      },
    ],
    [
      "a storage read that answers for another origin",
      (page) => {
        page.session.read = async () => ({ origin: "https://other.example", items: [] });
      },
    ],
    [
      "a host that cannot read the rest of the site's data",
      (page) => {
        Object.assign(page, { otherSiteData: undefined });
      },
    ],
  ];

  for (const [name, keep] of kept) {
    it(`with ${name}, refuses the page itself and offers only its clean address from then on`, async () => {
      const s = setup();
      const { handle, page } = await visiting(s);
      keep(page);
      expect(await s.gifts.give("t1", samePage(s, handle))).toEqual({
        ok: false,
        text: m.cardBrowserGiveNotPlain(),
      });
      stillPrivate(s);
      expect(s.browsers.launchedFact("t1")).toMatchObject({ give: { clean: ORDERS } });
      expect(s.browsers.launchedFact("t1")).not.toHaveProperty("give.same");
      expect(s.changes).toContain("t1");
    });
  }

  it("refuses the page itself when it became ineligible after the view showed it eligible", async () => {
    const s = setup();
    const { handle, page } = await visiting(s);
    expect(s.browsers.launchedFact("t1")).toMatchObject({ give: { same: true } });
    const { visit } = samePage(s, handle);
    page.formSent = true;
    expect(
      await s.browsers.handOverLaunched("t1", handle, "shop.example", visit, () => undefined),
    ).toEqual({
      ok: false,
      text: m.cardBrowserGiveNotPlain(),
    });
    stillPrivate(s);
  });
});

describe("a clean page at an address the captain confirmed", () => {
  it("files a new task with only that address and the captain's words, and the private page stays theirs", async () => {
    const s = setup();
    const { handle, page } = await visiting(s, PRIVATE_ADDRESS);
    page.formSent = true;
    const posted = page.effects.length;
    expect(await s.gifts.give("t1", cleanPage(handle))).toEqual({ ok: true, taskId: "g1" });
    const task = s.tasks.get("g1");
    expect(task).toMatchObject({ kind: "work", status: "open", title: WORDS });
    expect(task?.prompt).toContain(`Open ${ORDERS} with`);
    expect(task?.prompt).toContain(WORDS);
    expect(task?.prompt).toContain("the final submission is theirs");
    const text = recordText(s, "g1");
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(PAGE_TITLE);
    expect(s.started).toEqual([task?.key || "g1"]);
    // The private page sends nothing again and stays the captain's own browser.
    expect(page.effects.slice(posted)).toEqual([]);
    expect(s.tasks.get("t1")).toMatchObject({ kind: "operation", status: "active" });
    expect(s.browsers.launchedFact("t1")).toMatchObject({ state: "open", control: "captain" });
  });

  it("refuses an address that could carry the private page's state, and files nothing", async () => {
    const s = setup();
    const { handle } = await visiting(s);
    for (const clean of [
      PRIVATE_ADDRESS,
      `${ORDERS}?session=${TOKEN}`,
      `${ORDERS}#latest`,
      "https://robin:secret@shop.example/orders",
      "file:///Users/robin/orders.html",
      "shop.example/orders",
    ]) {
      expect(await s.gifts.give("t1", cleanPage(handle, { kind: "new" }, clean))).toEqual({
        ok: false,
        text: m.cardBrowserGiveAddress(),
      });
    }
    expect(s.tasks.get("g1")).toBeUndefined();
    stillPrivate(s);
  });

  it("refuses a handle from before and a site the page left", async () => {
    const s = setup();
    const { handle } = await visiting(s);
    expect(
      await s.gifts.give("t1", cleanPage({ ...handle, generation: handle.generation + 1 })),
    ).toEqual({ ok: false, text: m.cardBrowserLaunchGone() });
    expect(await s.gifts.give("t1", { ...cleanPage(handle), site: "news.example" })).toEqual({
      ok: false,
      text: m.cardBrowserLaunchMoved(),
    });
    expect(s.tasks.get("g1")).toBeUndefined();
    stillPrivate(s);
  });

  it("wakes an open task's crewmate once with the address and the captain's words", async () => {
    const s = setup();
    seedTask(s.tasks, {
      id: "w1",
      title: "Track the parcels",
      status: "running",
      sessionFile: "w1.jsonl",
    });
    const { handle } = await visiting(s, PRIVATE_ADDRESS);
    expect(s.gifts.recipients("t1").map((row) => row.taskId)).toEqual(["w1"]);
    const request = cleanPage(handle, { kind: "task", task: "w1" });
    expect(await s.gifts.give("t1", request)).toEqual({ ok: true, taskId: "w1" });
    expect(await s.gifts.give("t1", request)).toEqual({ ok: true, taskId: "w1" });
    expect(s.given).toEqual([
      {
        taskId: "w1",
        given: { address: ORDERS, words: WORDS, once: expect.stringMatching(/^browser-given:/) },
      },
    ]);
    expect(JSON.stringify(s.given)).not.toContain(TOKEN);
    expect(recordText(s, "w1")).not.toContain(TOKEN);
    expect(s.started).toEqual([]);
    expect(s.browsers.launchedFact("t1")).toMatchObject({ state: "open", control: "captain" });
  });

  it("opens the address in a browser the recipient opened after the wake was queued, with nothing of the private page", async () => {
    const s = setup();
    seedTask(s.tasks, {
      id: "w1",
      title: "Track the parcels",
      status: "running",
      sessionFile: "w1.jsonl",
    });
    const { handle, page } = await visiting(s, PRIVATE_ADDRESS);
    page.cookies.cookies.push({ ...SESSION });
    page.store.put("https://shop.example", { cart: "4471" });
    expect(await s.gifts.give("t1", cleanPage(handle, { kind: "task", task: "w1" }))).toEqual({
      ok: true,
      taskId: "w1",
    });
    // The crewmate opened a browser of its own before the wake reached it, then opens the address there.
    await s.browsers.forTask("w1").navigate({ url: "https://news.example/" });
    const own = s.pages.at(-1) as FakePage;
    await s.browsers.forTask("w1").navigate({ url: s.given[0]?.given.address ?? "" });
    expect(s.pages.at(-1)).toBe(own);
    expect(own.current).toBe(ORDERS);
    expect(own.cookies.cookies).toEqual([]);
    expect(own.store.of("https://shop.example")).toEqual({});
    expect(s.browsers.launchedFact("t1")).toMatchObject({ state: "open", control: "captain" });
  });

  it("refuses an open task whose crewmate is not working on it, and the browser's own task", async () => {
    const s = setup();
    seedTask(s.tasks, { id: "q1", title: "Not started", status: "queued" });
    seedTask(s.tasks, {
      id: "c1",
      title: "Cancelled",
      status: "cancelled",
      sessionFile: "c1.jsonl",
    });
    seedTask(s.tasks, {
      id: "r1",
      title: "Review",
      status: "running",
      sessionFile: "r1.jsonl",
      shape: { kind: "review", kind_source: "firstmate:declared" },
    });
    const { handle } = await visiting(s);
    expect(s.gifts.recipients("t1")).toEqual([]);
    for (const task of ["q1", "c1", "r1", "t1", "missing"]) {
      expect(await s.gifts.give("t1", cleanPage(handle, { kind: "task", task }))).toEqual({
        ok: false,
        text: m.cardBrowserGiveRecipient(),
      });
    }
    stillPrivate(s);
  });

  it("never offers or wakes a task holding a browser of its own or running on another computer", async () => {
    const s = setup();
    seedTask(s.tasks, {
      id: "b1",
      title: "Has a browser",
      status: "running",
      sessionFile: "b1.jsonl",
    });
    seedTask(s.tasks, {
      id: "m1",
      title: "On another computer",
      status: "running",
      sessionFile: "m1.jsonl",
      deviceId: "mini",
    });
    await s.browsers.forTask("b1").navigate({ url: "https://news.example/" });
    expect(s.browsers.isOpen("b1")).toBe(true);
    const { handle } = await visiting(s, PRIVATE_ADDRESS);
    expect(s.gifts.recipients("t1")).toEqual([]);
    for (const task of ["b1", "m1"]) {
      expect(await s.gifts.give("t1", cleanPage(handle, { kind: "task", task }))).toEqual({
        ok: false,
        text: m.cardBrowserGiveRecipient(),
      });
    }
    stillPrivate(s);
  });

  it("checks the recipient again as it wakes it, refusing one that opened a browser since the list", async () => {
    const s = setup();
    seedTask(s.tasks, {
      id: "w1",
      title: "Track the parcels",
      status: "running",
      sessionFile: "w1.jsonl",
    });
    const { handle } = await visiting(s, PRIVATE_ADDRESS);
    expect(s.gifts.recipients("t1").map((row) => row.taskId)).toEqual(["w1"]);
    await s.browsers.forTask("w1").navigate({ url: "https://news.example/" });
    expect(await s.gifts.give("t1", cleanPage(handle, { kind: "task", task: "w1" }))).toEqual({
      ok: false,
      text: m.cardBrowserGiveRecipient(),
    });
    stillPrivate(s);
  });
});
