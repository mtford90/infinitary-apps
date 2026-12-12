import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { TASK_BROWSER_PAGE } from "@shared/taskBrowser";
import type { TaskDetail } from "@shared/tasks";
import { ASK_WORDS } from "../../src/core/browser/browserLaunches";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { APP_CATALOG_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { promptInput } from "./prompt";
import { SHOWN_ENTRY } from "./stack";
import { closeSite, filesHolding, pageFillsView, pageSays, SIZE } from "./taskBrowser";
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
 * captain's click.
 *
 * Data: a made-up bank page this journey serves on this Mac, whose sign-in
 * address sets a session cookie and which offers a statement to download;
 * the system's save sheet is stood in for by the path it answers. The first
 * mate is the mock provider's catalog script, which calls `app_change
 * open-browser` with the value the message names, so it proves the host's
 * side only. Completion signals: the view's typed hooks, the task's record,
 * the bank page's own words read in the hidden page, the tool answer the
 * first mate was sent, and the files the app home and the chosen place hold.
 */

/** The bank page's title, which must never reach the record or the disk. */
const BANK_TITLE = "Harbour Savings statements";
const SESSION = "harbour_session";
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

/** Type an address in the field and open it, as the captain does. */
async function typeAddress(view: Locator, address: string): Promise<void> {
  const field = addressField(view);
  await field.fill(address);
  await pressKey(field, "Enter");
}

/** Close browser, at the control button's place, then wait for the task to close. */
async function closeBrowser(app: LaunchedApp, view: Locator, taskId: string): Promise<void> {
  await view.locator("[data-browser-control-button] button").click();
  await expect(view).toHaveCount(0);
  await expect.poll(async () => (await detailOf(app.page, taskId))?.status).toBe("done");
}

test("a browser you open is yours alone, and ends with nothing of its page kept", async () => {
  const site = createServer((request, response) => {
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

    await test.step("Keep my sign-in keeps the site you sign in to, and only on your click", async () => {
      const keep = asked.view.locator('[data-browser-launched-sign-in="keep"]');
      await expect(keep).toContainText(m.cardBrowserLaunchKeep({ site: host }));
      await expect(asked.view.locator('[data-browser-launched-sign-in="use"]')).toHaveCount(0);
      await keep.click();
      await expect(asked.view.locator("[data-browser-keeping]")).toHaveAttribute(
        "data-browser-keeping",
        host,
      );
      await typeAddress(asked.view, `${bankUrl}sign-in`);
      await expect.poll(() => pageSays(app.app, `${bankUrl}sign-in`, "state")).toBe("Signed in");
      await closeBrowser(app, asked.view, asked.taskId);
      const kept = join(app.userDataDir, "web-sign-ins");
      expect(
        readdirSync(kept)
          .filter((name) => name.endsWith(".json"))
          .map((name) => JSON.parse(readFileSync(join(kept, name), "utf8")).site),
      ).toEqual([host]);
    });

    await test.step("the next browser opens signed out, and Use my sign-in signs it in", async () => {
      const next = await openBrowser(app);
      await typeAddress(next.view, bankUrl);
      await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed out");
      const use = next.view.locator('[data-browser-launched-sign-in="use"]');
      await expect(use).toContainText(m.cardBrowserLaunchUse({ site: host }));
      await use.click();
      await expect.poll(() => pageSays(app.app, bankUrl, "state")).toBe("Signed in");
      await closeBrowser(app, launchedView(app.page), next.taskId);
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

    await test.step("a window that loads again ends the browser it showed, and its task", async () => {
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
    await app.close();
    await provider.close();
    await closeSite(site);
  }
});
