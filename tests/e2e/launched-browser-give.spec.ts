import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Locator, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import type { BrowserGive } from "@shared/taskBrowser";
import type { TaskDetail } from "@shared/tasks";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { startMockProvider } from "./mockProvider";
import {
  browserGiveJourney,
  GIVE_CLEAN_WORDS,
  GIVE_WAKE_WORDS,
  MOCK_GIVE_CLEAN_REPORT,
  MOCK_GIVE_WAKE_REPORT,
} from "./scenarios/browserGive";
import { SHOWN_ENTRY } from "./stack";
import { closeSite, onPage, pageCookieNames, pageSays } from "./taskBrowser";
import { focusOn, pressKey, runFromSearch, typeInto } from "./windowKeys";

/**
 * Give to crewmate on a browser of the captain's own (docs/task-browser.md,
 * "Giving a page to a crewmate"). The task's goal: the page itself never
 * goes and stays private, even after a plain visit or once a site's redirect
 * signed it in at a bare address; a clean page at an address the captain
 * confirms goes instead, to a new crewmate that starts once or through an
 * open task's inbox, with none of the private page's cookies; a task that
 * holds a browser of its own is not offered; a Give pressed after the page
 * left the site its panel opened on is refused; nothing of the private page,
 * its title included, reaches a record; a form is never sent again; closing
 * the private browser after a Give leaves the crewmate's task working; and
 * the whole of it works from the keyboard.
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
/** The order page's title signed out, which the private browser's own task keeps out of its record too. */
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

/** Wait until the browser offers Give to crewmate, which it does once its page shows a website. */
async function offersGive(page: Page, taskId: string): Promise<void> {
  await expect
    .poll(async () => {
      const fact = await page.evaluate((id) => window.infinitary.browser.launched(id), taskId);
      return fact?.state === "open" ? fact.give : undefined;
    })
    .toBeTruthy();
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

test("a page you opened stays private, and a crewmate gets only a clean page at the address you confirm", async () => {
  // Two browsers, two crewmates, a start and a wake: an Intel Mac runs it past the default minute.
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
  const other = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<!doctype html><title>Elsewhere</title><body><h1 id="state">Elsewhere</h1></body>`,
    );
  });
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  /** A page on another site, another port of this Mac. */
  const elsewhere = `http://127.0.0.1:${(other.address() as AddressInfo).port}/elsewhere`;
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
      await test.step("Give to crewmate shows once a page is open, offers only a clean page, and Escape closes it sending nothing", async () => {
        const opened = await openBrowser(app);
        await expect(opened.view.locator("[data-browser-give-open]")).toHaveCount(0);
        await addressField(opened.view).fill(orders);
        await pressKey(addressField(opened.view), "Enter");
        await expect.poll(() => pageSays(app.app, orders, "state")).toBe("Order 4471");
        await offersGive(app.page, opened.taskId);
        const give = await tabToGive(app, opened.view);
        await app.page.keyboard.press("Enter");
        const form = opened.view.locator("[data-browser-give]");
        // Even a page the captain only looked at stays private: the panel offers its clean address.
        await expect(form.locator("[data-browser-give-what]")).toHaveText(m.cardBrowserGiveKept());
        await expect(form.locator("[data-browser-give-address]")).toHaveValue(orders);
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
        return { ...opened, handle: { session, generation }, give };
      });

    await test.step("a Give opened on one site and pressed after the page left for another is refused, filing and waking nothing", async () => {
      await tabToGive(app, first.view);
      await app.page.keyboard.press("Enter");
      const form = first.view.locator("[data-browser-give]");
      await expect(form.locator("[data-browser-give-address]")).toHaveValue(orders);
      // While the panel is open the page leaves for another site, which Give would now offer.
      await onPage(app.app, orders, `location.href = ${JSON.stringify(elsewhere)}`);
      await expect.poll(() => pageSays(app.app, elsewhere, "state")).toBe("Elsewhere");
      await expect
        .poll(async () => {
          const fact = await app.page.evaluate(
            (id) => window.infinitary.browser.launched(id),
            first.taskId,
          );
          return fact?.state === "open" ? fact.give?.clean : undefined;
        })
        .toBe(elsewhere);
      const words = form.locator("[data-browser-give-words]");
      await typeInto(words, GIVE_CLEAN_WORDS);
      await pressKey(words, "Enter");
      // The panel sends the site it was opened on, which the page has left.
      await expect(form.locator("[data-browser-give-refusal]")).toHaveText(
        m.cardBrowserLaunchMoved(),
      );
      expect(await taskTitled(app.page, GIVE_CLEAN_WORDS)).toBeUndefined();
      expect(provider.requestBodies()).toEqual([]);
      await app.page.keyboard.press("Escape");
      await expect(form).toHaveCount(0);
      await addressField(first.view).fill(orders);
      await pressKey(addressField(first.view), "Enter");
      await expect.poll(() => pageSays(app.app, orders, "state")).toBe("Order 4471");
    });

    const cleanTask =
      await test.step("after a sign-in redirect, Give files a new crewmate's task with only the confirmed address, which it opens with none of the private page's cookies", async () => {
        await tabToGive(app, first.view);
        await app.page.keyboard.press("Enter");
        const form = first.view.locator("[data-browser-give]");
        // While the panel is open the page follows a sign-in redirect on its own, back to the bare order page.
        await onPage(app.app, orders, `location.href = ${JSON.stringify(welcome)}`);
        await expect.poll(() => pageCookieNames(app.app, orders)).toContain("session");
        await expect.poll(() => pageSays(app.app, orders, "state")).toBe("Order 4471");
        const loaded = loads.length;
        const words = form.locator("[data-browser-give-words]");
        await typeInto(words, GIVE_CLEAN_WORDS);
        await pressKey(words, "Enter");
        await expect(form).toHaveCount(0);
        await expect.poll(() => focused(first.give)).toBe(true);
        // The signed-in page stays open, private and the captain's.
        await expect(first.view.locator("[data-browser-private]")).toBeVisible();
        await expect(first.view).toHaveAttribute("data-browser-state", "captain");
        await expect.poll(() => taskTitled(app.page, GIVE_CLEAN_WORDS)).toBeTruthy();
        const taskId = (await taskTitled(app.page, GIVE_CLEAN_WORDS)) ?? "";
        await expect
          .poll(async () => JSON.stringify(await detailOf(app.page, taskId)), {
            timeout: 90_000,
          })
          .toContain(MOCK_GIVE_CLEAN_REPORT);
        const detail = await detailOf(app.page, taskId);
        const record = JSON.stringify(detail);
        expect(record).toContain("Order 4471");
        holdsNothingPrivate(record);
        // What the app wrote names the confirmed address and the captain's words.
        expect(detail?.goal).toContain(`Open ${orders} with`);
        expect(detail?.title).toBe(GIVE_CLEAN_WORDS);
        // The crewmate's page loaded the address in a context of its own: no session cookie went with it.
        expect(loads.length).toBeGreaterThan(loaded);
        for (const cookie of loads.slice(loaded)) expect(cookie).not.toContain(TOKEN);
        expect(await starts(app.page, taskId)).toBe(1);
        // The private browser's own task names none of its pages, before or after the Give.
        const own = await detailOf(app.page, first.taskId);
        expect(own).toMatchObject({ kind: "operation", status: "active" });
        holdsNothingPrivate(JSON.stringify(own));
        expect(JSON.stringify(own)).not.toContain(PLAIN_TITLE);
        expect(JSON.stringify(own)).not.toContain("/orders");
        // The same confirmation again gets the first one's answer and starts nothing more.
        const request: BrowserGive = {
          handle: first.handle,
          site: host,
          words: GIVE_CLEAN_WORDS,
          to: { kind: "new" },
          clean: orders,
        };
        expect(
          await app.page.evaluate(([id, give]) => window.infinitary.browser.give(id, give), [
            first.taskId,
            request,
          ] as const),
        ).toEqual({ ok: true, taskId });
        expect(await starts(app.page, taskId)).toBe(1);
        // A confirmation naming no clean address, as one for the page itself would, never reaches the core.
        const { clean: _clean, ...pageItself } = request;
        await expect(
          app.page.evaluate(
            ([id, give]) => window.infinitary.browser.give(id, give as BrowserGive),
            [first.taskId, pageItself] as const,
          ),
        ).rejects.toThrow();
        await expect(first.view).toHaveAttribute("data-browser-state", "captain");
        return taskId;
      });

    await test.step("closing the private browser after a Give ends it and its task, and leaves the crewmate's task working", async () => {
      await closeBrowser(app, first.view, first.taskId);
      const detail = await detailOf(app.page, cleanTask);
      expect(detail?.status).not.toBe("done");
      expect(detail?.status).not.toBe("dropped");
      expect(detail?.browser).toMatchObject({ state: "open" });
    });

    const second =
      await test.step("a form sent from a private page leaves only its clean address to give, and a task holding a browser is not offered", async () => {
        const opened = await openBrowser(app);
        // The clean page's crewmate has a browser at the bare order page too: reads find a page by
        // the start of its address, so this one's address is its own.
        const ownOrders = `${orders}?from=second`;
        await addressField(opened.view).fill(ownOrders);
        await pressKey(addressField(opened.view), "Enter");
        await expect.poll(() => pageSays(app.app, ownOrders, "state")).toBe("Order 4471");
        // The page's own button sends its form, as a click in it would.
        await onPage(app.app, ownOrders, "document.getElementById('confirm').click()");
        await expect.poll(() => posts).toBe(1);
        await expect
          .poll(() => pageSays(app.app, `http://${host}/orders/confirm`, "state"))
          .toBe("Order 4471");
        // The window reads the browser's fact again after each move; the panel takes the address it shows then.
        await expect(addressField(opened.view)).toHaveValue(`http://${host}/orders/confirm`);
        await offersGive(app.page, opened.taskId);
        await tabToGive(app, opened.view);
        await app.page.keyboard.press("Enter");
        const form = opened.view.locator("[data-browser-give]");
        await expect(form.locator("[data-browser-give-address]")).toHaveValue(
          `http://${host}/orders/confirm`,
        );
        // The clean page's task still holds the browser its crewmate opened.
        const to = form.locator("[data-browser-give-to]");
        await expect(to.locator(`option[value="${cleanTask}"]`)).toHaveCount(0);
        await app.page.keyboard.press("Escape");
        await expect(form).toHaveCount(0);
        expect(
          await app.page.evaluate((id) => window.infinitary.browser.stop(id), cleanTask),
        ).toEqual({ ok: true });
        return opened;
      });

    await test.step("an open task's crewmate gets that clean page through its inbox, once its browser stopped, and the form is never sent again", async () => {
      const loaded = loads.length;
      await tabToGive(app, second.view);
      await app.page.keyboard.press("Enter");
      const form = second.view.locator("[data-browser-give]");
      const to = form.locator("[data-browser-give-to]");
      await expect(to.locator(`option[value="${cleanTask}"]`)).toHaveCount(1);
      await to.selectOption(cleanTask);
      await expect(form.locator("[data-browser-give-what]")).toHaveText(
        m.cardBrowserGiveKeptTask(),
      );
      const words = form.locator("[data-browser-give-words]");
      await typeInto(words, GIVE_WAKE_WORDS);
      await pressKey(words, "Enter");
      await expect(form).toHaveCount(0);
      await expect
        .poll(async () => JSON.stringify(await detailOf(app.page, cleanTask)), {
          timeout: 90_000,
        })
        .toContain(MOCK_GIVE_WAKE_REPORT);
      const record = JSON.stringify(await detailOf(app.page, cleanTask));
      expect(record).toContain(GIVE_WAKE_WORDS);
      holdsNothingPrivate(record);
      // An ordinary load of the confirmed address: the shop counted no second POST.
      expect(loads.length).toBeGreaterThan(loaded);
      expect(posts).toBe(1);
      // A wake, never a second start.
      expect(await starts(app.page, cleanTask)).toBe(1);
      await expect(second.view.locator("[data-browser-private]")).toBeVisible();
      expect(await detailOf(app.page, second.taskId)).toMatchObject({
        kind: "operation",
        status: "active",
      });
    });
  } finally {
    await app.close();
    await provider.close();
    await closeSite(site);
    await closeSite(other);
  }
});
