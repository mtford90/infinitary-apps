import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { KEPT_PARTITION, TASK_BROWSER_PAGE } from "@shared/taskBrowser";
import type { TaskDetail } from "@shared/tasks";
import { ASK_WORDS } from "../../src/core/browser/browserLaunches";
import { SMALLEST_WINDOW } from "../../src/shared/smallestWindow";
import { askFirstmate, conversation } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow, settled } from "./layout";
import { APP_CATALOG_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { promptInput } from "./prompt";
import { SHOWN_ENTRY } from "./stack";
import {
  closeSite,
  filesHolding,
  onPage,
  pageCookieNames,
  pageFillsView,
  pageSays,
  SIZE,
} from "./taskBrowser";
import { commandSearch, pressKey, pressWindowKey, runFromSearch } from "./windowKeys";

/**
 * A browser of the captain's own (docs/task-browser.md, "A browser you
 * open"), the captain's approved plan: Open browser, or the first mate's
 * asked launch, files one short task that holds a fresh browser the captain
 * holds from its first page, beside the conversation with the draft kept;
 * only that window reads the page; Hide keeps it, while Close, the window
 * loading again or a quit end it and its task with nothing of the page kept;
 * Hide and Close bring back the view it was opened from; a download goes
 * only where the captain chooses; a sign-in is used or kept only on the
 * captain's click, and on the captain's choice on the review, its pages stay
 * in their own private context while only that sign-in's cookies cross, and
 * Remove ends a browser that used it, keeping the site listed for another
 * try while the kept profile will not sign out of it.
 *
 * Data: a made-up bank page this journey serves on this Mac, whose sign-in
 * address sets a session cookie and which offers a statement to download,
 * and a made-up news page under another name that sets a cookie of its own;
 * the system's save sheet is stood in for by the path it answers, a slow
 * disk under the kept profile by its writes held until the journey lets them
 * land, and a kept profile that will not sign out by its cookie removals
 * failing. The first mate is the mock provider's catalog script, which calls
 * `app_change open-browser` with the value the message names, so it proves
 * the host's side only. Completion signals: the view's typed hooks, the
 * task's record, the bank page's own words read in the hidden page, the tool
 * answer the first mate was sent, and the files the app home, its temporary
 * folder and the chosen place hold.
 */

/** The bank page's title, which must never reach the record or the disk. */
const BANK_TITLE = "Harbour Savings statements";
const SESSION = "harbour_session";
/** The other site's page and cookie, which must never reach the kept profile. */
const NEWS_TITLE = "Quay Daily front page";
const NEWS_COOKIE = "quay_reader";
/** The statement the bank offers as a download, saved only where the captain chooses. */
const STATEMENT = "Harbour Savings statement 0417";

function bankPage(signedIn: boolean): string {
  return `<!doctype html><title>${BANK_TITLE}</title><body><p id="state">${signedIn ? "Signed in" : "Signed out"}</p></body>`;
}

const launchedView = (page: Page): Locator => page.locator(`${SHOWN_ENTRY} [data-task-browser]`);
const addressField = (view: Locator): Locator =>
  view.getByRole("textbox", { name: m.cardBrowserAddress(), exact: true });

/** Whether the window's own document has this element focused, as a hidden window's frame answers it. */
const focused = (target: Locator) =>
  target.evaluate((element) => element.ownerDocument.activeElement === element);

function detailOf(page: Page, taskId: string): Promise<TaskDetail | null> {
  return page.evaluate((id) => window.infinitary.tasks.detail(id), taskId);
}

/** Reproduce the initial layout overtaking the one-shot address on its way to the host. */
async function resizeBeforeAskedAddress(app: LaunchedApp, address: string): Promise<void> {
  await app.app.evaluate(({ ipcMain }, address) => {
    type Handler = Parameters<typeof ipcMain.handle>[1];
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const inputChannel = "inf:browser:input";
    const sizeChannel = "inf:browser:size";
    const input = handlers.get(inputChannel);
    const size = handlers.get(sizeChannel);
    if (!input || !size) throw new Error("Missing browser input or size handler");

    let opening!: (taskId: string) => void;
    let resized!: () => void;
    const opened = new Promise<string>((resolve) => {
      opening = resolve;
    });
    const sized = new Promise<void>((resolve) => {
      resized = resolve;
    });
    const replace = (channel: string, handler: Handler) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
    };
    replace(sizeChannel, async (event, taskId, room) => {
      if (room && taskId === (await opened)) {
        replace(sizeChannel, size);
        try {
          return await size(event, taskId, room);
        } finally {
          resized();
        }
      }
      return size(event, taskId, room);
    });
    replace(inputChannel, async (event, taskId, request) => {
      if (request?.kind !== "open" || request.url !== address) return input(event, taskId, request);
      replace(inputChannel, input);
      opening(taskId);
      await sized;
      return input(event, taskId, request);
    });
  }, address);
}

/** The tasks a launch filed: the board's rows titled as Open browser titles them. */
async function browserTasks(page: Page): Promise<string[]> {
  const { tasks } = await page.evaluate(() => window.infinitary.tasks.board());
  return tasks
    .filter((task) => task.title === m.cardBrowserWord() && task.status === "active")
    .map((task) => task.id);
}

/** Open browser from command search; the task whose view comes forward. */
async function openBrowser(app: LaunchedApp): Promise<{ taskId: string; view: Locator }> {
  await runFromSearch(app.app, app.page, "browser.open");
  const view = launchedView(app.page);
  await expect(view).toHaveAttribute("data-browser-state", "captain");
  const taskId = (await view.getAttribute("data-task-browser")) ?? "";
  return { taskId, view };
}

/**
 * Moves to the view on the browser's right, as the captain does: ⌥⌘→ on a
 * Mac, and from search on a Ctrl system, where Ctrl+Alt and an arrow
 * belongs to the desktop, so `views.right` has no key there
 * (docs/keyboard.md, "Keys on each system").
 */
const stepViewRight = (app: LaunchedApp): Promise<void> =>
  process.platform === "darwin"
    ? pressWindowKey(app.app, "Right", ["meta", "alt"])
    : runFromSearch(app.app, app.page, "views.right");

/** Type an address in the field and open it, as the captain does. */
async function typeAddress(view: Locator, address: string): Promise<void> {
  const field = addressField(view);
  await field.fill(address);
  await pressKey(field, "Enter");
}

/** Where the built-in engine keeps the kept profile on disk (`KEPT_PARTITION`). */
const keptProfile = (app: LaunchedApp): string =>
  join(app.userDataDir, "Partitions", "task-browser-kept");

/** The sites the list under Website sign-ins holds, as their files name them. */
function listedSites(app: LaunchedApp): string[] {
  const kept = join(app.userDataDir, "web-sign-ins");
  if (!existsSync(kept)) return [];
  return readdirSync(kept)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(kept, name), "utf8")).site);
}

/** The download folders the app stages a browser's downloads in under its temporary folder. */
async function stagedDownloads(app: LaunchedApp): Promise<string[]> {
  // The core stages under Node's tmpdir, which follows TMPDIR; Electron's temp path on a Mac ignores it.
  const temp = await app.app.evaluate(() => process.getBuiltinModule("node:os").tmpdir());
  return readdirSync(temp).filter((name) => name.startsWith("infinitary-download-"));
}

/**
 * Holds every write to the kept profile's cookies until `landKeptWrites`,
 * as a slow disk would, counting the writes that reached it.
 */
async function stallKeptWrites(app: LaunchedApp): Promise<void> {
  await app.app.evaluate(({ session }, partition) => {
    const cookies = session.fromPartition(partition).cookies;
    const set = cookies.set;
    const held = globalThis as { keptWrites?: number; landKeptWrites?: () => void };
    const landed = new Promise<void>((resolve) => {
      held.landKeptWrites = () => {
        cookies.set = set;
        resolve();
      };
    });
    held.keptWrites = 0;
    cookies.set = async (details) => {
      held.keptWrites = (held.keptWrites ?? 0) + 1;
      await landed;
      return set.call(cookies, details);
    };
  }, KEPT_PARTITION);
}

/** The questions in sight in the shown conversation: each round any of whose box shows in its body. */
function roundsInSight(page: Page): Promise<string[]> {
  return conversation(page)
    .locator("[data-conversation-rounds]")
    .evaluate((list) => {
      let body = list.parentElement;
      while (body && !/auto|scroll/.test(getComputedStyle(body).overflowY))
        body = body.parentElement;
      const box = body?.getBoundingClientRect();
      if (!box) return [];
      return [...list.querySelectorAll<HTMLElement>("[data-conversation-round]")]
        .filter((round) => {
          const { top, bottom } = round.getBoundingClientRect();
          return bottom > box.top + 1 && top < box.bottom - 1;
        })
        .map((round) => round.dataset.conversationRound ?? "");
    });
}

/** Close browser, at the control button's place, then wait for the task to close. */
async function closeBrowser(app: LaunchedApp, view: Locator, taskId: string): Promise<void> {
  await view.locator("[data-browser-control-button] button").click();
  await expect(view).toHaveCount(0);
  await expect.poll(async () => (await detailOf(app.page, taskId))?.status).toBe("done");
}

test("a browser you open is yours alone, and ends with nothing of its page kept", async () => {
  // One journey of a dozen browser opens and closes: an Intel Mac runs it past the default minute.
  test.setTimeout(3 * 60_000);
  /** A download the bank never finishes, held open until the journey's end. */
  const unfinished: { end: () => void }[] = [];
  const site = createServer((request, response) => {
    if (request.url === "/news") {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": `${NEWS_COOKIE}=n1; Path=/; Max-Age=3600`,
      });
      response.end(
        `<!doctype html><title>${NEWS_TITLE}</title><body><p id="state">News</p></body>`,
      );
      return;
    }
    if (request.url === "/archive.txt") {
      response.writeHead(200, {
        "content-type": "text/plain",
        "content-length": "1000000",
        "content-disposition": 'attachment; filename="archive.txt"',
      });
      // Chromium holds a text body back to sniff its type until 512 bytes or its end arrive, so the part sent passes that.
      response.write(`partial archive\n${".".repeat(2048)}`);
      unfinished.push(response);
      return;
    }
    if (request.url === "/statement.txt") {
      response.writeHead(200, {
        "content-type": "text/plain",
        "content-disposition": 'attachment; filename="statement.txt"',
      });
      response.end(STATEMENT);
      return;
    }
    const signedIn =
      request.url === "/sign-in" || (request.headers.cookie ?? "").includes(`${SESSION}=`);
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      ...(request.url === "/sign-in"
        ? { "set-cookie": `${SESSION}=s1; Path=/; HttpOnly; Max-Age=3600` }
        : {}),
    });
    response.end(bankPage(signedIn));
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${(site.address() as AddressInfo).port}`;
  const bankUrl = `http://${host}/`;
  const newsUrl = `http://localhost:${(site.address() as AddressInfo).port}/news`;
  const provider = await startMockProvider();
  let app = await launchApp({ reuseMockProvider: provider });
  const toolAnswers = () => provider.requestBodies().join("\n");
  try {
    await resizeWindow(app.app, app.page, { width: 1440, height: 900 });
    const draft = "Draft for the first mate about the statement";
    await promptInput(app.page).fill(draft);

    const first =
      await test.step("Open browser opens a blank page you hold, the address field focused, the draft kept", async () => {
        const opened = await openBrowser(app);
        await expect.poll(() => focused(addressField(opened.view))).toBe(true);
        await expect(addressField(opened.view)).toHaveValue("");
        await expect(opened.view.locator("[data-browser-private]")).toContainText(
          m.cardBrowserLaunchPrivate(),
        );
        await expect(promptInput(app.page)).toHaveValue(draft);
        const detail = await detailOf(app.page, opened.taskId);
        expect(detail).toMatchObject({ kind: "operation", status: "active" });
        // The task's own fact, which the record, the first mate and a view read, holds nothing.
        expect(detail?.browser).toBeUndefined();
        expect(await browserTasks(app.page)).toEqual([opened.taskId]);
        expect(provider.requestBodies()).toEqual([]);
        return opened;
      });

    await test.step("a typed address opens in it at the room its view gives, and the record hears nothing of the page", async () => {
      await typeAddress(first.view, bankUrl);
      await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed out");
      // Not maximized, the view still gives its page the room: nobody else reads it at the check's size.
      await expect
        .poll(() => pageFillsView(app.page, app.app, first.taskId, bankUrl))
        .toMatch(SIZE);
      expect(await pageFillsView(app.page, app.app, first.taskId, bankUrl)).not.toBe(
        `${TASK_BROWSER_PAGE.width}x${TASK_BROWSER_PAGE.height}`,
      );
      const detail = await detailOf(app.page, first.taskId);
      expect(detail?.browser).toBeUndefined();
      expect(JSON.stringify(detail)).not.toContain(host);
      expect(JSON.stringify(detail)).not.toContain(BANK_TITLE);
    });

    await test.step("Hide puts it away while the page runs, and Open browser brings the same one back", async () => {
      await first.view.getByRole("button", { name: "Hide", exact: true }).click();
      await expect(launchedView(app.page)).toHaveCount(0);
      await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed out");
      const again = await openBrowser(app);
      expect(again.taskId).toBe(first.taskId);
      expect(await browserTasks(app.page)).toEqual([first.taskId]);
      await expect(addressField(again.view)).toHaveValue(bankUrl);
    });

    await test.step("the first mate's ask while command search is open opens nothing and says why", async () => {
      await pressWindowKey(app.app, "k", ["meta"]);
      await expect(commandSearch(app.page).dialog).toBeVisible();
      await app.page.evaluate(
        (text) => window.infinitary.conversation.send(text),
        `${APP_CATALOG_PROMPT_MARKER}${JSON.stringify({ action: "open-browser", value: {} })}`,
      );
      await expect.poll(toolAnswers).toContain(ASK_WORDS.busy);
      await app.page.keyboard.press("Escape");
      await expect(commandSearch(app.page).dialog).toHaveCount(0);
      expect(await browserTasks(app.page)).toEqual([first.taskId]);
    });

    await test.step("Close browser ends it and its task, with nothing of the page in the record", async () => {
      await openBrowser(app);
      await closeBrowser(app, launchedView(app.page), first.taskId);
      expect(await pageSays(app.app, bankUrl, "state")).toBeNull();
      const detail = await detailOf(app.page, first.taskId);
      expect(detail?.browser).toBeUndefined();
      expect(detail?.events.map((event) => event.text)).toContain(m.recordBrowserLaunched());
      expect(JSON.stringify(detail)).not.toContain(host);
      expect(await browserTasks(app.page)).toEqual([]);
      // A fresh browser's site data lives in memory alone: no file holds its page.
      expect(filesHolding(app.userDataDir, BANK_TITLE)).toEqual([]);
      expect(filesHolding(app.userDataDir, bankUrl)).toEqual([]);
    });

    const asked =
      await test.step("the first mate's ask opens one at the address it names, and hears no page", async () => {
        await resizeBeforeAskedAddress(app, bankUrl);
        await askFirstmate(
          app.page,
          `${APP_CATALOG_PROMPT_MARKER}${JSON.stringify({ action: "open-browser", value: { address: bankUrl } })}`,
        );
        const view = launchedView(app.page);
        await expect(view).toHaveAttribute("data-browser-state", "captain");
        await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed out");
        expect(toolAnswers()).toContain(ASK_WORDS.openedAt);
        const taskId = (await view.getAttribute("data-task-browser")) ?? "";
        expect(await browserTasks(app.page)).toEqual([taskId]);
        return { taskId, view };
      });

    await test.step("Keep my sign-in carries out that site's sign-in alone, made with no move and left at once, and Close never waits for its write", async () => {
      const keep = asked.view.locator('[data-browser-launched-sign-in="keep"]');
      await expect(keep).toContainText(m.cardBrowserLaunchKeep({ site: host }));
      await expect(asked.view.locator('[data-browser-launched-sign-in="use"]')).toHaveCount(0);
      await keep.click();
      await expect(asked.view.locator("[data-browser-keeping]")).toHaveAttribute(
        "data-browser-keeping",
        host,
      );
      await stallKeptWrites(app);
      // The bank signs the page in from the page itself, and the captain leaves for another site at once.
      expect(await onPage(app.app, bankUrl, 'fetch("/sign-in").then(() => "signed")')).toBe(
        "signed",
      );
      await typeAddress(asked.view, newsUrl);
      await expect.poll(() => pageSays(app.app, newsUrl, "state")).toBe("News");
      expect(await pageCookieNames(app.app, newsUrl)).toEqual(
        expect.arrayContaining([SESSION, NEWS_COOKIE]),
      );
      await closeBrowser(app, asked.view, asked.taskId);
      // The browser and its task ended while the kept profile's write still waits; it lands after.
      expect(
        await app.app.evaluate(() => (globalThis as { keptWrites?: number }).keptWrites),
      ).toBeGreaterThan(0);
      expect(listedSites(app)).toEqual([]);
      await app.app.evaluate(() =>
        (globalThis as { landKeptWrites?: () => void }).landKeptWrites?.(),
      );
      await expect.poll(() => listedSites(app)).toEqual([host]);
      // The kept profile holds the bank's sign-in, and nothing of either page or the other site.
      expect(filesHolding(keptProfile(app), SESSION)).not.toEqual([]);
      expect(filesHolding(app.userDataDir, NEWS_COOKIE)).toEqual([]);
      expect(filesHolding(app.userDataDir, NEWS_TITLE)).toEqual([]);
      expect(filesHolding(app.userDataDir, BANK_TITLE)).toEqual([]);
    });

    await test.step("Use my sign-in signs the next browser in privately, and nothing of another site it opens reaches the disk", async () => {
      const next = await openBrowser(app);
      await typeAddress(next.view, bankUrl);
      await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed out");
      expect(await pageCookieNames(app.app, bankUrl)).toEqual([]);
      const use = next.view.locator('[data-browser-launched-sign-in="use"]');
      await expect(use).toContainText(m.cardBrowserLaunchUse({ site: host }));
      await use.click();
      await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed in");
      expect(await pageCookieNames(app.app, bankUrl)).toEqual([SESSION]);
      await typeAddress(next.view, newsUrl);
      await expect.poll(() => pageSays(app.app, newsUrl, "state")).toBe("News");
      await closeBrowser(app, next.view, next.taskId);
      expect(listedSites(app)).toEqual([host]);
      expect(filesHolding(app.userDataDir, NEWS_COOKIE)).toEqual([]);
      expect(filesHolding(app.userDataDir, NEWS_TITLE)).toEqual([]);
      expect(filesHolding(app.userDataDir, BANK_TITLE)).toEqual([]);
    });

    await test.step("Remove ends a browser that used the sign-in, and its task, and keeps the site listed for another try when the kept profile will not sign out", async () => {
      const using = await openBrowser(app);
      await typeAddress(using.view, bankUrl);
      await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed out");
      await using.view.locator('[data-browser-launched-sign-in="use"]').click();
      await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed in");
      // The kept profile's browser refuses to remove a cookie, as one that holds it busy does.
      await app.app.evaluate(({ session }, partition) => {
        const cookies = session.fromPartition(partition).cookies;
        const remove = cookies.remove;
        (globalThis as { removeAgain?: () => void }).removeAgain = () => {
          cookies.remove = remove;
        };
        cookies.remove = async () => {
          throw new Error("the cookie store is busy");
        };
      }, KEPT_PARTITION);
      expect(
        await app.page.evaluate((named) => window.infinitary.browser.removeSignIn(named), host),
      ).toEqual({
        ok: false,
        text: `This computer could not sign the kept profile out of ${host}. Remove it again.`,
      });
      await expect(launchedView(app.page)).toHaveCount(0);
      await expect.poll(async () => (await detailOf(app.page, using.taskId))?.status).toBe("done");
      expect(await pageSays(app.app, bankUrl, "state")).toBeNull();
      expect(listedSites(app)).toEqual([host]);
      await app.app.evaluate(() => (globalThis as { removeAgain?: () => void }).removeAgain?.());
      expect(
        await app.page.evaluate((named) => window.infinitary.browser.removeSignIn(named), host),
      ).toEqual({ ok: true });
      expect(listedSites(app)).toEqual([]);
      expect(filesHolding(app.userDataDir, BANK_TITLE)).toEqual([]);
    });

    await test.step("Hide and Close bring back Settings at the section it was opened from, its tab focused", async () => {
      await app.page.getByRole("button", { name: m.shellTopBarSettings(), exact: true }).click();
      const tab = app.page.locator('[data-settings-tab="keyboard"]');
      await tab.click();
      await expect(tab).toBeFocused();
      const fromSettings = await openBrowser(app);
      await fromSettings.view.getByRole("button", { name: "Hide", exact: true }).click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(tab).toBeFocused();
      const again = await openBrowser(app);
      expect(again.taskId).toBe(fromSettings.taskId);
      await closeBrowser(app, again.view, again.taskId);
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(tab).toBeFocused();
      await pressKey(tab, "Escape");
      await expect(tab).toHaveCount(0);
    });

    await test.step("a download goes only where you choose in the save sheet, and stays after Close", async () => {
      const chosen = join(app.homeDir, "Chosen", "statement.txt");
      mkdirSync(join(app.homeDir, "Chosen"), { recursive: true });
      await app.app.evaluate(({ dialog }, to) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: to });
      }, chosen);
      const own = await openBrowser(app);
      await typeAddress(own.view, `${bankUrl}statement.txt`);
      await expect.poll(() => existsSync(chosen) && readFileSync(chosen, "utf8")).toBe(STATEMENT);
      await closeBrowser(app, own.view, own.taskId);
      expect(readFileSync(chosen, "utf8")).toBe(STATEMENT);
      expect(filesHolding(app.userDataDir, STATEMENT)).toEqual([]);
      expect(JSON.stringify(await detailOf(app.page, own.taskId))).not.toContain("statement");
    });

    await test.step("a save that fails leaves the chosen place as it was, and says so naming no page", async () => {
      const nowhere = join(app.homeDir, "Gone", "statement.txt");
      await app.app.evaluate(({ dialog }, to) => {
        const warned: string[] = [];
        (globalThis as { warned?: string[] }).warned = warned;
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: to });
        dialog.showMessageBox = (async (...args: unknown[]) => {
          warned.push((args.at(-1) as { message: string }).message);
          return { response: 0, checkboxChecked: false };
        }) as typeof dialog.showMessageBox;
      }, nowhere);
      const own = await openBrowser(app);
      await typeAddress(own.view, `${bankUrl}statement.txt`);
      await expect
        .poll(() => app.app.evaluate(() => (globalThis as { warned?: string[] }).warned))
        .toEqual([m.cardBrowserLaunchSaveFailed()]);
      expect(existsSync(join(app.homeDir, "Gone"))).toBe(false);
      await closeBrowser(app, own.view, own.taskId);
    });

    await test.step("Close cancels a save still downloading, and a file already at the chosen place stays whole", async () => {
      const folder = join(app.homeDir, "Chosen");
      const chosen = join(folder, "archive.txt");
      // e2e-fixture: input -- An older file at the place the save sheet answers, which Close must leave whole.
      writeFileSync(chosen, "an older archive");
      await app.app.evaluate(({ dialog }, to) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: to });
      }, chosen);
      await expect.poll(() => stagedDownloads(app)).toEqual([]);
      const own = await openBrowser(app);
      await typeAddress(own.view, `${bankUrl}archive.txt`);
      await expect.poll(() => unfinished.length).toBe(1);
      await expect.poll(async () => (await stagedDownloads(app)).length).toBe(1);
      await closeBrowser(app, own.view, own.taskId);
      expect(readFileSync(chosen, "utf8")).toBe("an older archive");
      expect(readdirSync(folder).sort()).toEqual(["archive.txt", "statement.txt"]);
      expect(filesHolding(app.userDataDir, "partial archive")).toEqual([]);
      // The part already downloaded goes with the folder it was staged in.
      await expect.poll(() => stagedDownloads(app)).toEqual([]);
    });

    await test.step("a window that loads again ends the browser it held, hidden or shown, and its task", async () => {
      const hidden = await openBrowser(app);
      await typeAddress(hidden.view, bankUrl);
      await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed out");
      await hidden.view.getByRole("button", { name: "Hide", exact: true }).click();
      await expect(launchedView(app.page)).toHaveCount(0);
      await app.page.reload();
      await expect
        .poll(async () => (await detailOf(app.page, hidden.taskId))?.status, { timeout: 30_000 })
        .toBe("done");
      expect(await pageSays(app.app, bankUrl, "state")).toBeNull();
      const lost = await openBrowser(app);
      await typeAddress(lost.view, bankUrl);
      await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed out");
      await app.page.reload();
      await expect
        .poll(async () => (await detailOf(app.page, lost.taskId))?.status, { timeout: 30_000 })
        .toBe("done");
      expect(await pageSays(app.app, bankUrl, "state")).toBeNull();
    });

    await test.step("a quit ends an open one, and nothing opens it again after the start", async () => {
      const open = await openBrowser(app);
      await typeAddress(open.view, bankUrl);
      await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed out");
      const { userDataDir, homeDir } = app;
      await app.close();
      app = await launchApp({ reuseMockProvider: provider, userDataDir, homeDir });
      const detail = await detailOf(app.page, open.taskId);
      expect(detail).toMatchObject({ status: "done" });
      expect(detail?.browser).toBeUndefined();
      expect(await pageSays(app.app, bankUrl, "state")).toBeNull();
      await expect(launchedView(app.page)).toHaveCount(0);
    });
  } finally {
    for (const response of unfinished) response.end();
    await app.close();
    await provider.close();
    await closeSite(site);
  }
});

/**
 * The approved plan keeps the conversation the browser covers, and the
 * review of this change asked that its reading place hold return after
 * return at the smallest window, where the browser takes the one view.
 * Data: 25 asks the mock provider answers, read past half-way down.
 * Failure: a return that brings another question to the top, or loses the
 * draft.
 */
test("at the smallest window the conversation comes back at the question being read, return after return", async () => {
  test.setTimeout(180_000);
  const app = await launchApp({ withMockProvider: true });
  try {
    await resizeWindow(app.app, app.page, SMALLEST_WINDOW);
    for (let asked = 1; asked <= 25; asked += 1)
      await askFirstmate(
        app.page,
        `Question ${asked}: what is on my list, and what is due before Friday?`,
      );
    const draft = "Draft I am still writing";
    await promptInput(app.page).fill(draft);
    await runFromSearch(app.app, app.page, "firstmate.reply");
    await expect(conversation(app.page)).toBeVisible();
    await conversation(app.page)
      .locator("[data-conversation-rounds]")
      .evaluate((list) => {
        let body = list.parentElement;
        while (body && !/auto|scroll/.test(getComputedStyle(body).overflowY))
          body = body.parentElement;
        if (body) body.scrollTop = Math.round((body.scrollHeight - body.clientHeight) * 0.6);
      });
    const reading = await settled(app.page, () => roundsInSight(app.page));
    expect(reading.length).toBeGreaterThan(1);
    let browser = "";
    for (const back of ["the view to its right", "Esc", "the view to its right", "Esc"] as const) {
      const opened = await openBrowser(app);
      browser ||= opened.taskId;
      expect(opened.taskId).toBe(browser);
      if (back === "Esc")
        await pressKey(opened.view.getByRole("button", { name: "Hide", exact: true }), "Escape");
      else await stepViewRight(app);
      await expect(launchedView(app.page)).toHaveCount(0);
      await expect(conversation(app.page)).toBeVisible();
      const returned = await settled(app.page, () => roundsInSight(app.page));
      expect(returned, `back by ${back}`).toEqual(reading);
      await expect(promptInput(app.page)).toHaveValue(draft);
    }
  } finally {
    await app.close();
  }
});
