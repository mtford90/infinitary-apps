import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Locator, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { RETURN_CONTROL_LABEL, TAKE_CONTROL_LABEL } from "@shared/taskBrowser";
import type { TaskDetail } from "@shared/tasks";
import { GIVEN_NOTICE } from "../../src/core/browser/launchedBrowsers";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { startMockProvider } from "./mockProvider";
import {
  browserGiveJourney,
  GIVE_CLEAN_WORDS,
  GIVE_SAME_WORDS,
  GIVE_WAKE_WORDS,
  MOCK_GIVE_CLEAN_REPORT,
  MOCK_GIVE_SAME_REPORT,
  MOCK_GIVE_WAKE_REPORT,
} from "./scenarios/browserGive";
import { SHOWN_ENTRY } from "./stack";
import { closeSite, onPage, pageCookieNames, pageSays } from "./taskBrowser";
import { focusOn, pressKey, runFromSearch, typeInto } from "./windowKeys";

/**
 * Give to crewmate on a browser of the captain's own (docs/task-browser.md,
 * "Giving a page to a crewmate"). The task's goal: the page itself goes to a
 * new crewmate only from a plain visit, on the browser's own task, which
 * starts once, and Take control and Return control then work there as on
 * any task's browser; a page a site's redirect signed in at a bare address
 * stays private, and so does one that sent a form and nothing else, a Give
 * the captain opened before that is refused rather than sent for the page as
 * it is now, and a clean page at an address the captain confirms goes
 * instead, to a new crewmate or through an open task's inbox, with none of
 * the private page's cookies; a task that holds a browser of its own is
 * never offered; nothing of the private page, its title included, reaches a
 * record; a form is
 * never sent again; closing the handed-off browser leaves the crewmate's
 * task open; and the whole of it works from the keyboard.
 *
 * Data: a made-up shop's order page this journey serves on this Mac, whose
 * welcome address signs in with a session cookie on its way to the order
 * page, as a sign-in redirect does, which counts each
 * POST and keeps the cookies each page load sent. The first mate and the
 * crewmates are the stand-in's `browserGiveJourney` script, so it proves the
 * host's side only. Completion signals: the view's typed hooks, the tasks'
 * records, the crewmates' reports quoting their browser's answers word for
 * word, and what the shop saw.
 */

/** The order page's title while signed in, which names its customer and must never reach a record. */
const PAGE_TITLE = "Order 4471 for Robin Ash";
/** The order page's title signed out, which a page given as it is keeps out of every record too. */
const PLAIN_TITLE = "Order 4471 · Ships Thursday";
/** The shop's session token, which its welcome redirect sets as a cookie. */
const TOKEN = "tok-58213";

/** The shop's order page: it names the customer only to a request its session token signs in. */
const ordersPage = (signedIn: boolean): string =>
  `<!doctype html><title>${signedIn ? PAGE_TITLE : PLAIN_TITLE}</title><body><h1 id="state">Order 4471</h1><p>Ships on Thursday.</p><form method="post" action="/orders/confirm"><button id="confirm">Confirm the order</button></form></body>`;

const launchedView = (page: Page): Locator => page.locator(`${SHOWN_ENTRY} [data-task-browser]`);
const addressField = (view: Locator): Locator =>
  view.getByRole("textbox", { name: m.cardBrowserAddress(), exact: true });

/** Whether the window's own document has this element focused. */
const focused = (target: Locator) =>
  target.evaluate((element) => element.ownerDocument.activeElement === element);

function detailOf(page: Page, taskId: string): Promise<TaskDetail | null> {
  return page.evaluate((id) => window.infinitary.tasks.detail(id), taskId);
}

/** How many crewmates the task's record says started: one dispatch each. */
async function starts(page: Page, taskId: string): Promise<number> {
  const detail = await detailOf(page, taskId);
  return detail?.events.filter((event) => event.kind === "dispatched").length ?? 0;
}

/** The task the board lists under this title, once it is there. */
async function taskTitled(page: Page, title: string): Promise<string | undefined> {
  const { tasks } = await page.evaluate(() => window.infinitary.tasks.board());
  return tasks.find((task) => task.title === title)?.id;
}

/** Open browser from command search; the task whose view comes forward. */
async function openBrowser(app: LaunchedApp): Promise<{ taskId: string; view: Locator }> {
  await runFromSearch(app.app, app.page, "browser.open");
  const view = launchedView(app.page);
  await expect(view).toHaveAttribute("data-browser-state", "captain");
  return { taskId: (await view.getAttribute("data-task-browser")) ?? "", view };
}

/**
 * Close browser, at the control button's place, then wait for the task to close. Another
 * task's browser view may come forward in its place, so the wait names this one's task.
 */
async function closeBrowser(app: LaunchedApp, view: Locator, taskId: string): Promise<void> {
  await view.locator("[data-browser-control-button] button").click();
  await expect(app.page.locator(`[data-task-browser="${taskId}"]`)).toHaveCount(0);
  await expect.poll(async () => (await detailOf(app.page, taskId))?.status).toBe("done");
}

/**
 * Wait until the browser offers its page itself: the host reads the site's data once the page
 * loaded, and offers the page only after that read found nothing.
 */
async function offersPageItself(page: Page, taskId: string): Promise<void> {
  await expect
    .poll(async () => {
      const fact = await page.evaluate((id) => window.infinitary.browser.launched(id), taskId);
      return fact?.state === "open" && fact.give?.same === true;
    })
    .toBe(true);
}

/** Tab from the address field until Give to crewmate holds focus, as the captain reaches it. */
async function tabToGive(app: LaunchedApp, view: Locator): Promise<Locator> {
  const give = view.locator("[data-browser-give-open]");
  await focusOn(addressField(view));
  for (let tabs = 0; tabs < 12 && !(await focused(give)); tabs += 1) {
    await app.page.keyboard.press("Tab");
  }
  expect(await focused(give)).toBe(true);
  return give;
}

test("a page you only looked at goes to a crewmate as it is, and anything more keeps it private", async () => {
  // Three browsers, three crewmates and their starts: an Intel Mac runs it past the default minute.
  test.setTimeout(6 * 60_000);
  let posts = 0;
  /** The cookies each page load sent, in order. */
  const loads: string[] = [];
  const site = createServer((request, response) => {
    if (request.method === "POST") posts += 1;
    else loads.push(request.headers.cookie ?? "");
    if (request.url === "/welcome") {
      // A sign-in redirect: the session is set on the way, and only the bare order page shows.
      response.writeHead(302, { location: "/orders", "set-cookie": `session=${TOKEN}; Path=/` });
      response.end();
      return;
    }
    const signedIn = (request.headers.cookie ?? "").includes(TOKEN);
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      ...(signedIn ? { "set-cookie": `session=${TOKEN}; Path=/` } : {}),
    });
    response.end(ordersPage(signedIn));
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${(site.address() as AddressInfo).port}`;
  const orders = `http://${host}/orders`;
  const welcome = `http://${host}/welcome`;
  const provider = await startMockProvider({ scenarios: [browserGiveJourney] });
  const app = await launchApp({ reuseMockProvider: provider });
  /** Nothing of the private page: neither its token nor its signed-in title. */
  const holdsNothingPrivate = (record: string) => {
    expect(record).not.toContain(TOKEN);
    expect(record).not.toContain(PAGE_TITLE);
  };
  try {
    await resizeWindow(app.app, app.page, { width: 1440, height: 900 });

    const first =
      await test.step("Give to crewmate shows once a page is open, and Escape closes it sending nothing", async () => {
        const opened = await openBrowser(app);
        await expect(opened.view.locator("[data-browser-give-open]")).toHaveCount(0);
        await addressField(opened.view).fill(orders);
        await pressKey(addressField(opened.view), "Enter");
        await expect.poll(() => pageSays(app.app, orders, "state")).toBe("Order 4471");
        await offersPageItself(app.page, opened.taskId);
        const give = await tabToGive(app, opened.view);
        await app.page.keyboard.press("Enter");
        const form = opened.view.locator("[data-browser-give]");
        await expect(form).toHaveAttribute("data-browser-give", "same");
        await expect(form.locator("[data-browser-give-what]")).toHaveText(
          m.cardBrowserGiveSame({ site: host }),
        );
        await expect.poll(() => focused(form.locator("[data-browser-give-words]"))).toBe(true);
        await app.page.keyboard.press("Escape");
        await expect(form).toHaveCount(0);
        await expect.poll(() => focused(give)).toBe(true);
        expect(await detailOf(app.page, opened.taskId)).toMatchObject({
          kind: "operation",
          status: "active",
        });
        expect(provider.requestBodies()).toEqual([]);
        const fact = await app.page.evaluate(
          (id) => window.infinitary.browser.launched(id),
          opened.taskId,
        );
        const { session, generation } = fact ?? {};
        if (fact?.state !== "open" || session === undefined || generation === undefined)
          throw new Error("the captain's browser is not open");
        return { ...opened, handle: { session, generation }, visit: fact.give?.visit };
      });

    await test.step("the page itself goes to a new crewmate on the browser's own task, which starts once and reads it fresh", async () => {
      await tabToGive(app, first.view);
      await app.page.keyboard.press("Enter");
      const words = first.view.locator("[data-browser-give-words]");
      await typeInto(words, GIVE_SAME_WORDS);
      await pressKey(words, "Enter");
      await expect(app.page.locator("[data-browser-private]")).toHaveCount(0);
      await expect
        .poll(async () => JSON.stringify(await detailOf(app.page, first.taskId)), {
          timeout: 90_000,
        })
        .toContain(MOCK_GIVE_SAME_REPORT);
      const detail = await detailOf(app.page, first.taskId);
      if (!detail) throw new Error("the given page's task has no detail");
      expect(detail).toMatchObject({ kind: "work", title: GIVE_SAME_WORDS });
      // The whole record, the captain's own view of the browser included.
      const record = JSON.stringify(detail);
      // The crewmate's first look is of the page as the captain left it, as one it has not seen.
      expect(record).toContain(GIVEN_NOTICE);
      expect(record).toContain("Order 4471");
      // The page went as it is, so its title stays out of the record, the captain's view of it included.
      expect(record).not.toContain(PLAIN_TITLE);
      // The crewmate reads the page it was given with its address bare, as after a return.
      // The record is JSON, so the read's line break reads as `\\n`.
      expect(record).toContain(`url: ${orders}\\n`);
      holdsNothingPrivate(record);
      // What the app wrote of it names the site and the captain's words, never the page's address.
      const written = JSON.stringify({ title: detail.title, goal: detail.goal });
      expect(written).toContain(host);
      expect(written).not.toContain("/orders");
      expect(posts).toBe(0);
      expect(await starts(app.page, first.taskId)).toBe(1);
      // The same confirmation again gets the first one's answer, and the old handle moves nothing more.
      const again = (words: string) =>
        app.page.evaluate(([id, request]) => window.infinitary.browser.give(id, request), [
          first.taskId,
          {
            handle: first.handle,
            site: host,
            words,
            to: { kind: "new" as const },
            visit: first.visit,
          },
        ] as const);
      expect(await again(GIVE_SAME_WORDS)).toEqual({ ok: true, taskId: first.taskId });
      expect(await again(`${GIVE_SAME_WORDS} Now.`)).toEqual({
        ok: false,
        text: m.cardBrowserLaunchGone(),
      });
      expect(await starts(app.page, first.taskId)).toBe(1);
    });

    await test.step("after a move within the given page, the record still names its site and bare address while this window keeps its title and address", async () => {
      const view = launchedView(app.page);
      const browserTab = app.page.locator(`${SHOWN_ENTRY} [data-task-tab="browser"]`);
      await expect(browserTab).toContainText(PLAIN_TITLE);
      // A script's history entry moves the address and keeps the document the captain gave.
      const moved = `${orders}?tab=shipping`;
      await onPage(app.app, orders, `history.pushState(null, "", ${JSON.stringify(moved)})`);
      // This window reads the page's own address once the move reached the task's browser.
      await expect(addressField(view)).toHaveValue(moved);
      await expect(browserTab).toContainText(PLAIN_TITLE);
      const detail = await detailOf(app.page, first.taskId);
      expect(detail?.browser).toMatchObject({ title: host, url: orders });
      const shared = JSON.stringify(detail);
      expect(shared).not.toContain(PLAIN_TITLE);
      expect(shared).not.toContain("tab=shipping");
    });

    await test.step("Take control and Return control work on the handed-off browser as on any task's", async () => {
      const view = launchedView(app.page);
      await expect(view).toHaveAttribute("data-task-browser", first.taskId);
      await view
        .locator("[data-browser-chrome]")
        .getByRole("button", { name: TAKE_CONTROL_LABEL })
        .click();
      await expect(view).toHaveAttribute("data-browser-state", "captain", { timeout: 30_000 });
      await view
        .locator("[data-browser-chrome]")
        .getByRole("button", { name: RETURN_CONTROL_LABEL })
        .click();
      await expect(view).not.toHaveAttribute("data-browser-state", "captain", { timeout: 30_000 });
      expect(await starts(app.page, first.taskId)).toBe(1);
    });

    await test.step("stopping the handed-off browser ends the browser and leaves the crewmate's task open", async () => {
      expect(
        await app.page.evaluate((id) => window.infinitary.browser.stop(id), first.taskId),
      ).toEqual({ ok: true });
      await expect.poll(() => pageSays(app.app, orders, "state")).toBeNull();
      const detail = await detailOf(app.page, first.taskId);
      expect(detail?.status).not.toBe("done");
      expect(detail?.status).not.toBe("dropped");
    });

    const second =
      await test.step("a page a redirect signed in at a bare address stays private, and a Give opened before that is refused", async () => {
        const opened = await openBrowser(app);
        expect(opened.taskId).not.toBe(first.taskId);
        await addressField(opened.view).fill(orders);
        await pressKey(addressField(opened.view), "Enter");
        await expect.poll(() => pageSays(app.app, orders, "state")).toBe("Order 4471");
        await offersPageItself(app.page, opened.taskId);
        await tabToGive(app, opened.view);
        await app.page.keyboard.press("Enter");
        const form = opened.view.locator("[data-browser-give]");
        await expect(form).toHaveAttribute("data-browser-give", "same");
        // While the panel is open the page follows a sign-in redirect on its own, back to the bare order page.
        await onPage(app.app, orders, `location.href = ${JSON.stringify(welcome)}`);
        await expect.poll(() => pageCookieNames(app.app, orders)).toContain("session");
        await expect.poll(() => pageSays(app.app, orders, "state")).toBe("Order 4471");
        // The read after that load found the session, so the page is no plain visit from then on.
        await expect
          .poll(async () => {
            const fact = await app.page.evaluate(
              (id) => window.infinitary.browser.launched(id),
              opened.taskId,
            );
            return fact?.state === "open" ? fact.give?.same : undefined;
          })
          .toBeUndefined();
        const words = form.locator("[data-browser-give-words]");
        await typeInto(words, GIVE_CLEAN_WORDS);
        await pressKey(words, "Enter");
        await expect(form.locator("[data-browser-give-refusal]")).toHaveText(
          m.cardBrowserGiveNotPlain(),
        );
        expect(await detailOf(app.page, opened.taskId)).toMatchObject({
          kind: "operation",
          status: "active",
        });
        await app.page.keyboard.press("Escape");
        await expect(form).toHaveCount(0);
        await tabToGive(app, opened.view);
        await app.page.keyboard.press("Enter");
        await expect(form).toHaveAttribute("data-browser-give", "clean");
        await expect(form.locator("[data-browser-give-what]")).toHaveText(m.cardBrowserGiveKept());
        await expect(form.locator("[data-browser-give-address]")).toHaveValue(orders);
        return opened;
      });

    const cleanTask =
      await test.step("Give files a new crewmate's task with only that address, which it opens with none of the private page's cookies", async () => {
        const loaded = loads.length;
        const words = second.view.locator("[data-browser-give-words]");
        await typeInto(words, GIVE_CLEAN_WORDS);
        await pressKey(words, "Enter");
        await expect(second.view.locator("[data-browser-give]")).toHaveCount(0);
        await expect(second.view.locator("[data-browser-private]")).toBeVisible();
        await expect.poll(() => taskTitled(app.page, GIVE_CLEAN_WORDS)).toBeTruthy();
        const taskId = (await taskTitled(app.page, GIVE_CLEAN_WORDS)) ?? "";
        await expect
          .poll(async () => JSON.stringify(await detailOf(app.page, taskId)), {
            timeout: 90_000,
          })
          .toContain(MOCK_GIVE_CLEAN_REPORT);
        const record = JSON.stringify(await detailOf(app.page, taskId));
        expect(record).toContain("Order 4471");
        holdsNothingPrivate(record);
        // The crewmate's page loaded the address in a context of its own: no session cookie went with it.
        expect(loads.length).toBeGreaterThan(loaded);
        for (const cookie of loads.slice(loaded)) expect(cookie).not.toContain(TOKEN);
        expect(await starts(app.page, taskId)).toBe(1);
        expect(await detailOf(app.page, second.taskId)).toMatchObject({
          kind: "operation",
          status: "active",
        });
        await expect(second.view).toHaveAttribute("data-browser-state", "captain");
        await closeBrowser(app, second.view, second.taskId);
        return taskId;
      });

    const third =
      await test.step("a page the captain only looked at, then sent a form from, stays private for the form alone", async () => {
        const opened = await openBrowser(app);
        await addressField(opened.view).fill(orders);
        await pressKey(addressField(opened.view), "Enter");
        await expect.poll(() => pageSays(app.app, orders, "state")).toBe("Order 4471");
        expect(await pageCookieNames(app.app, orders)).not.toContain("session");
        await offersPageItself(app.page, opened.taskId);
        await tabToGive(app, opened.view);
        await app.page.keyboard.press("Enter");
        const form = opened.view.locator("[data-browser-give]");
        // Before the form, the page could still go as it is.
        await expect(form).toHaveAttribute("data-browser-give", "same");
        await app.page.keyboard.press("Escape");
        await expect(form).toHaveCount(0);
        // The page's own button sends its form, as a click in it would.
        await onPage(app.app, orders, "document.getElementById('confirm').click()");
        await expect.poll(() => posts).toBe(1);
        await expect
          .poll(() => pageSays(app.app, `http://${host}/orders/confirm`, "state"))
          .toBe("Order 4471");
        const fact = await app.page.evaluate(
          (id) => window.infinitary.browser.launched(id),
          opened.taskId,
        );
        const { session, generation } = fact ?? {};
        if (fact?.state !== "open" || session === undefined || generation === undefined)
          throw new Error("the captain's browser is not open");
        // Asked for the page itself all the same, the host refuses it for the form alone.
        expect(
          await app.page.evaluate(([id, request]) => window.infinitary.browser.give(id, request), [
            opened.taskId,
            {
              handle: { session, generation },
              site: host,
              words: GIVE_WAKE_WORDS,
              to: { kind: "new" as const },
            },
          ] as const),
        ).toEqual({ ok: false, text: m.cardBrowserGiveNotPlain() });
        await tabToGive(app, opened.view);
        await app.page.keyboard.press("Enter");
        await expect(form).toHaveAttribute("data-browser-give", "clean");
        await expect(form.locator("[data-browser-give-address]")).toHaveValue(
          `http://${host}/orders/confirm`,
        );
        expect(await detailOf(app.page, opened.taskId)).toMatchObject({
          kind: "operation",
          status: "active",
        });
        return opened;
      });

    await test.step("an open task's crewmate gets that clean page through its inbox, the form never sent again, and a task holding a browser is not offered", async () => {
      const loaded = loads.length;
      const form = third.view.locator("[data-browser-give]");
      const to = form.locator("[data-browser-give-to]");
      // The first crewmate's browser stopped, so it may take one; the clean page's task holds its own.
      await expect(to.locator(`option[value="${first.taskId}"]`)).toHaveCount(1);
      await expect(to.locator(`option[value="${cleanTask}"]`)).toHaveCount(0);
      await to.selectOption(first.taskId);
      const words = form.locator("[data-browser-give-words]");
      await typeInto(words, GIVE_WAKE_WORDS);
      await pressKey(words, "Enter");
      await expect(form).toHaveCount(0);
      await expect
        .poll(async () => JSON.stringify(await detailOf(app.page, first.taskId)), {
          timeout: 90_000,
        })
        .toContain(MOCK_GIVE_WAKE_REPORT);
      const record = JSON.stringify(await detailOf(app.page, first.taskId));
      expect(record).toContain(GIVE_WAKE_WORDS);
      holdsNothingPrivate(record);
      // An ordinary load of the confirmed address: the shop counted no second POST.
      expect(loads.length).toBeGreaterThan(loaded);
      expect(posts).toBe(1);
      // A wake, never a second start.
      expect(await starts(app.page, first.taskId)).toBe(1);
      await expect(third.view.locator("[data-browser-private]")).toBeVisible();
    });
  } finally {
    await app.close();
    await provider.close();
    await closeSite(site);
  }
});
