import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { type BrowserGive, browserGiveSchema, type TaskBrowserHandle } from "@shared/taskBrowser";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, flush, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type { HostCookie } from "../host";
import { HomeBrowsers, PlacedBrowsers } from "../placed/placedBrowsers";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { BrowserGifts, type BrowserGiven } from "./browserGifts";
import { BrowserImports } from "./browserImports";
import { LAUNCHED_REFUSAL } from "./launchedBrowsers";
import { PrivateSites } from "./privateSites";
import { WebSignIns } from "./webSignIns";

/**
 * Give to crewmate on a browser the captain opened (docs/task-browser.md,
 * "Giving a page to a crewmate"), over a real task record and the stand-in
 * host (tests/helpers/taskBrowserStandIn.ts). The task's goal: the
 * captain's confirmation binds the recipient, the task, the site and the
 * browser's current handle, and starts or wakes one crewmate once; the page
 * itself never goes, and stays private while a crewmate gets a clean page at
 * an address the captain confirmed; nothing of the private page reaches the
 * record; closing it after a Give leaves the crewmate's work alone.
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
    new BrowserImports(join(scratchDir("infinitary-give-imports-"), "imports.json")),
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
  return { handle: opened.handle, page };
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

/** The browser's task is still the captain's own browser, on the handle it opened with, which no shared read sees. */
function stillPrivateAfterGive(s: ReturnType<typeof setup>, handle: TaskBrowserHandle): void {
  expect(s.tasks.get("t1")).toMatchObject({ kind: "operation", status: "active" });
  expect(s.browsers.launchedFact("t1")).toMatchObject({
    state: "open",
    control: "captain",
    session: handle.session,
    generation: handle.generation,
  });
  expect(s.browsers.fact("t1")).toBeUndefined();
}

/** The browser's task is still the captain's own browser, and nothing started. */
function stillPrivate(s: ReturnType<typeof setup>, handle: TaskBrowserHandle): void {
  stillPrivateAfterGive(s, handle);
  expect(s.started).toEqual([]);
  expect(s.given).toEqual([]);
}

describe("the page itself never goes to a crewmate", () => {
  it("offers nothing on the blank page, and only the page's clean address after a visit, even a plain one", async () => {
    const s = setup();
    s.tasks.capture.fileLaunchedBrowser({ id: "t1", title: "Browser", actor: "captain" });
    await s.browsers.launch("t1");
    s.browsers.watch("t1", () => undefined);
    expect(s.browsers.launchedFact("t1")).not.toHaveProperty("give");
    await s.browsers.captainInput("t1", { kind: "open", url: ORDERS });
    await flush();
    expect(s.browsers.launchedFact("t1")).toMatchObject({ give: { clean: ORDERS } });
    expect(s.browsers.launchedFact("t1")).not.toHaveProperty("give.same");
    await s.browsers.captainInput("t1", { kind: "open", url: PRIVATE_ADDRESS });
    await flush();
    expect(s.browsers.launchedFact("t1")).toMatchObject({ give: { clean: ORDERS } });
  });

  it("takes no confirmation without a clean address, as a request for the page itself would come", () => {
    const request = {
      handle: { session: "s1", generation: 1 },
      site: "shop.example",
      words: WORDS,
      to: { kind: "new" },
    };
    expect(browserGiveSchema.safeParse(request).success).toBe(false);
    expect(browserGiveSchema.safeParse({ ...request, visit: 1 }).success).toBe(false);
    expect(browserGiveSchema.safeParse({ ...request, clean: ORDERS }).success).toBe(true);
  });

  it("keeps the page private and its task the captain's after a Give from a plain visit, while every crewmate read stays refused", async () => {
    const s = setup();
    const { handle, page } = await visiting(s);
    const loads = page.effects.length;
    expect(await s.gifts.give("t1", cleanPage(handle))).toEqual({ ok: true, taskId: "g1" });
    stillPrivateAfterGive(s, handle);
    expect((await s.browsers.forTask("t1").inspect({})).text).toBe(LAUNCHED_REFUSAL);
    // The private page sends nothing and loads nothing for the Give.
    expect(page.effects.slice(loads)).toEqual([]);
    expect(recordText(s, "t1")).not.toContain(PAGE_TITLE);
  });

  it("closing the browser after a Give ends it and its own task, never the crewmate's task or browser", async () => {
    const s = setup();
    seedTask(s.tasks, {
      id: "w1",
      title: "Track the parcels",
      status: "running",
      sessionFile: "w1.jsonl",
    });
    const { handle } = await visiting(s);
    expect(await s.gifts.give("t1", cleanPage(handle, { kind: "task", task: "w1" }))).toEqual({
      ok: true,
      taskId: "w1",
    });
    expect(await s.gifts.give("t1", cleanPage(handle))).toEqual({ ok: true, taskId: "g1" });
    await s.browsers.forTask("w1").navigate({ url: ORDERS });
    expect(s.browsers.stopByCaptain("t1")).toEqual({ ok: true });
    await flush();
    expect(s.ended).toEqual(["t1"]);
    expect(s.browsers.launchedFact("t1")).toBeUndefined();
    expect(s.browsers.fact("w1")).toMatchObject({ state: "open" });
    expect(s.tasks.get("w1")).toMatchObject({ status: "active" });
    expect(s.tasks.get("g1")).toMatchObject({ kind: "work", status: "open" });
  });
});

describe("a clean page at an address the captain confirmed", () => {
  it("files a new task with only that address and the captain's words, and the private page stays theirs", async () => {
    const s = setup();
    const { handle, page } = await visiting(s, PRIVATE_ADDRESS);
    // The site signed the private page in as it loaded.
    page.cookies.cookies.push({ ...SESSION });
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
    stillPrivateAfterGive(s, handle);
    // Its crewmate opens the address in a browser of its own, with none of the private page's cookies.
    await s.browsers
      .forTask("g1")
      .navigate({ url: task?.prompt.match(/Open (\S+) with/)?.[1] ?? "" });
    const own = s.pages.at(-1) as FakePage;
    expect(own).not.toBe(page);
    expect(own.current).toBe(ORDERS);
    expect(own.cookies.cookies).toEqual([]);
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
    stillPrivate(s, handle);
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
    stillPrivate(s, handle);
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
    stillPrivate(s, handle);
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
    stillPrivate(s, handle);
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
    stillPrivate(s, handle);
  });
});
