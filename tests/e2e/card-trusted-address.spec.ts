import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { pressPointer } from "./layout";
import { showCard } from "./stack";

/**
 * The ask: a plain http address a card links to "i would prefer it DOES open",
 * and a setting for it. A person lists the address in Settings › General; its
 * card links, and the ones written as words in the card and its thread, then
 * reach the browser, and nothing else does (docs/ui-plugins.md, "Trusted
 * addresses"). The system browser is a recorder here, and the host does not
 * exist.
 */
const ORIGIN = "http://deck.example.test:8473";
const LINK = `${ORIGIN}/picks.html?board=Demo`;
const WRITTEN = `${ORIGIN}/written`;
const THREAD = `${ORIGIN}/thread`;
const TITLE = "Picks are ready";

function seed(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  try {
    const cards = new CardStore(db);
    cards.upsert({
      id: "card-trusted",
      author: "firstmate",
      meta: "firstmate",
      priority: 30,
      title: TITLE,
      body: `<p><a href="${LINK}">Open the deck</a></p><p>Or go to ${WRITTEN}</p>`,
      status: "ready",
      createdAt: Date.now(),
      actions: [],
    });
    cards.appendMessage({ cardId: "card-trusted", who: "firstmate", text: `Also ${THREAD}` });
  } finally {
    db.close();
  }
}

const recordOpens = (launched: LaunchedApp) =>
  launched.app.evaluate(({ shell }) => {
    const recorded: string[] = [];
    (globalThis as { __fmOpened?: string[] }).__fmOpened = recorded;
    shell.openExternal = async (url: string) => {
      recorded.push(url);
    };
  });

const opened = (launched: LaunchedApp) =>
  launched.app.evaluate(() => (globalThis as { __fmOpened?: string[] }).__fmOpened ?? []);

test("a trusted address opens from a card and its thread, and only that address", async () => {
  const userDataDir = scratchDir("infinitary-trusted-address-");
  seed(userDataDir);
  let launched = await launchApp({ userDataDir, withMockProvider: true, gpuBenchmarking: true });
  try {
    let { page } = launched;
    await recordOpens(launched);
    await showCard(page, TITLE);
    const link = () => cardBody(page, TITLE).getByRole("link", { name: "Open the deck" });
    const written = () => cardBody(page, TITLE).getByRole("link", { name: WRITTEN });
    const said = () => page.locator('[data-thread-message="firstmate"]');
    const threadLink = () => said().getByRole("link", { name: THREAD });
    const refusedNotice = () => page.locator("[data-card-refused-link]");
    const list = () => page.locator("[data-private-sites]");
    const openSettings = async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "General", exact: true }).click();
    };
    const closeSettings = async () => {
      await page.keyboard.press("Escape");
      await showCard(page, TITLE);
    };

    await test.step("with nothing listed, the link is refused and the written addresses are words", async () => {
      expect(await page.evaluate(() => window.infinitary.app.trustedOrigins())).toEqual([]);
      await pressPointer(page, link());
      await expect(refusedNotice()).toHaveAttribute("data-refused-href", LINK);
      await expect(said()).toContainText(THREAD);
      await expect(written()).toHaveCount(0);
      await expect(threadLink()).toHaveCount(0);
      expect(await opened(launched)).toEqual([]);
    });

    await test.step("a wildcard is refused and a pasted address is listed, by keyboard", async () => {
      await openSettings();
      const add = page.getByRole("button", { name: "Add a trusted address" });
      await add.press("Enter");
      const field = page.getByRole("textbox", { name: "Trusted address" });
      await field.fill("http://*.example.test");
      await field.press("Enter");
      await expect(list().locator("[data-private-sites-error]")).toBeVisible();
      await field.fill(LINK);
      await field.press("Enter");
      await expect(page.getByRole("button", { name: `Remove ${ORIGIN}` })).toBeVisible();
      // The list is pushed before the add answers; Escape while the form is up would only cancel it.
      await expect(add).toBeFocused();
      expect(await page.evaluate(() => window.infinitary.app.trustedOrigins())).toEqual([ORIGIN]);
      await closeSettings();
    });

    await test.step("the card's link, its written address and the thread's all open", async () => {
      await pressPointer(page, link());
      await expect.poll(() => opened(launched)).toEqual([LINK]);
      await pressPointer(page, written());
      await expect.poll(() => opened(launched)).toEqual([LINK, WRITTEN]);
      await threadLink().click();
      await expect.poll(() => opened(launched)).toEqual([LINK, WRITTEN, THREAD]);
    });

    await test.step("the app still refuses every other address, and its other openers this one", async () => {
      const refused = [
        "http://deck.example.test:8474/",
        "http://deck.example.test/",
        "http://other.example.test:8473/",
        "http://sub.deck.example.test:8473/",
        "http://someone@deck.example.test:8473/",
        "ftp://deck.example.test:8473/",
        "file:///etc/passwd",
      ];
      const answers = await page.evaluate(async (urls) => {
        const out = [];
        for (const url of urls) out.push(await window.infinitary.app.openCardLink(url));
        return out;
      }, refused);
      expect(answers).toEqual(refused.map(() => ({ ok: false, refused: true })));
      expect(await page.evaluate((url) => window.infinitary.app.openExternal(url), LINK)).toEqual({
        ok: false,
        refused: true,
      });
      expect(await opened(launched)).toHaveLength(3);
      // What opened before the setting still does.
      for (const url of ["https://example.test/", "http://localhost:5173/"])
        expect(await page.evaluate((to) => window.infinitary.app.openCardLink(to), url)).toEqual({
          ok: true,
        });
    });

    await test.step("the list survives a restart, and Remove refuses the link again", async () => {
      await launched.close();
      launched = await launchApp({ userDataDir, withMockProvider: true, gpuBenchmarking: true });
      page = launched.page;
      await recordOpens(launched);
      await showCard(page, TITLE);
      await pressPointer(page, link());
      await expect.poll(() => opened(launched)).toEqual([LINK]);
      await openSettings();
      await page.getByRole("button", { name: `Remove ${ORIGIN}` }).click();
      await expect(list().locator("[data-private-sites-empty]")).toBeVisible();
      await closeSettings();
      await pressPointer(page, link());
      await expect(refusedNotice()).toHaveAttribute("data-refused-href", LINK);
      expect(await opened(launched)).toEqual([LINK]);
    });
  } finally {
    await launched.close();
  }
});
