import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { FRAME_BRIDGE_VERSION } from "../../src/shared/plugins/bridge";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { pressPointer } from "./layout";
import { showCard, shownEntry } from "./stack";
import { focusOn, pressWindowKey } from "./windowKeys";

/**
 * The ask: a plain http address a card links to "i would prefer it DOES open",
 * and a setting for it. A person lists the address in Settings › General; its
 * card links, and the ones written as words in the card and its thread, then
 * reach the browser, and nothing else does (docs/ui-plugins.md, "Trusted
 * addresses"). Only a press on the link counts, never the card's own script,
 * and the list is that computer's, not that of another controlling the same
 * first mate. The system browser is a recorder here, and the host does not
 * exist.
 */
const ORIGIN = "http://deck.example.test:8473";
const LINK = `${ORIGIN}/picks.html?board=Demo`;
const WRITTEN = `${ORIGIN}/written`;
const THREAD = `${ORIGIN}/thread`;
const TITLE = "Picks are ready";
/** Each differs from the trusted origin in one part: port, name, subdomain, user name or scheme. */
const OTHERS = [
  "http://deck.example.test:8474/",
  "http://deck.example.test/",
  "http://other.example.test:8473/",
  "http://sub.deck.example.test:8473/",
  "http://someone@deck.example.test:8473/",
  "ftp://deck.example.test:8473/",
];
/** A body's script clicking its own link and writing the bridge's message, while the card holds focus. */
const SCRIPT = `document.getElementById("try").addEventListener("click", function () {
  var link = document.querySelector("a");
  link.click();
  var address = link.getAttribute("href");
  parent.postMessage({ fm: ${FRAME_BRIDGE_VERSION}, type: "link", href: address }, "*");
});`;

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
      body: [
        `<p><a href="${LINK}">Open the deck</a></p><p>Or go to ${WRITTEN}</p>`,
        `<p>${OTHERS.map((url, at) => `<a href="${url}">Not it ${at + 1}</a>`).join(" ")}</p>`,
        `<p><button type="button" id="try">Try without a press</button></p>`,
        `<script>${SCRIPT}</script>`,
      ].join(""),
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
  test.setTimeout(240_000);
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

    await test.step("what is not one exact origin is refused and a pasted address is listed, by keyboard", async () => {
      await openSettings();
      const add = page.getByRole("button", { name: "Add a trusted address" });
      await add.press("Enter");
      const field = page.getByRole("textbox", { name: "Trusted address" });
      for (const entry of [
        "http://*.example.test",
        ".example.test",
        "https://deck.example.test:8473",
        "http://someone@deck.example.test:8473",
        "ftp://deck.example.test",
        "deck.example.test:8473",
      ]) {
        await field.fill(entry);
        // Typing clears the last refusal, so each entry earns its own.
        await expect(list().locator("[data-private-sites-error]")).toHaveCount(0);
        await field.press("Enter");
        await expect(list().locator("[data-private-sites-error]")).toBeVisible();
      }
      expect(await page.evaluate(() => window.infinitary.app.trustedOrigins())).toEqual([]);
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
      // Enter on the link is a press too.
      await pressPointer(page, link());
      await expect.poll(() => opened(launched)).toHaveLength(4);
      await page.keyboard.press("Enter");
      await expect.poll(() => opened(launched)).toEqual([LINK, WRITTEN, THREAD, LINK, LINK]);
    });

    await test.step("a card's links to any other origin are refused", async () => {
      for (const [at, url] of OTHERS.entries()) {
        await pressPointer(
          page,
          cardBody(page, TITLE).getByRole("link", { name: `Not it ${at + 1}` }),
        );
        await expect(refusedNotice()).toHaveAttribute("data-refused-href", url);
      }
      expect(await opened(launched)).toHaveLength(5);
    });

    await test.step("the card's own script opens nothing, though the card holds focus", async () => {
      await pressPointer(
        page,
        cardBody(page, TITLE).getByRole("button", { name: "Try without a press" }),
      );
      await expect(refusedNotice()).toHaveAttribute("data-refused-href", LINK);
      expect(await opened(launched)).toHaveLength(5);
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
      expect(await opened(launched)).toHaveLength(5);
      // What opened before the setting still does.
      const before = ["https://example.test/", "http://localhost:5173/"];
      for (const url of before)
        expect(await page.evaluate((to) => window.infinitary.app.openCardLink(to), url)).toEqual({
          ok: true,
        });
      expect((await opened(launched)).slice(5)).toEqual(before);
    });

    await test.step("another computer controlling this first mate trusts nothing", async () => {
      const invite = await page.evaluate(() => window.infinitary.devices.invite({ kind: "mac" }));
      const other = await launchApp({ gpuBenchmarking: true });
      try {
        // Joining starts the window over, so its answer may never return to this page.
        await other.page.evaluate((to) => {
          void window.infinitary.devices.join(to);
        }, invite.link);
        await expect(other.page.locator("[data-remote-control]")).toHaveAttribute(
          "data-remote-control",
          "in-reach",
        );
        await recordOpens(other);
        await showCard(other.page, TITLE);
        expect(await other.page.evaluate(() => window.infinitary.app.trustedOrigins())).toEqual([]);
        await expect(cardBody(other.page, TITLE).getByRole("link", { name: WRITTEN })).toHaveCount(
          0,
        );
        await pressPointer(
          other.page,
          cardBody(other.page, TITLE).getByRole("link", { name: "Open the deck" }),
        );
        await expect(other.page.locator("[data-card-refused-link]")).toHaveAttribute(
          "data-refused-href",
          LINK,
        );
        expect(await opened(other)).toEqual([]);
      } finally {
        await other.close();
      }
    });

    await test.step("ending and giving trust updates the card and thread on screen", async () => {
      await expect(written()).toHaveCount(1);
      await page.evaluate((origin) => window.infinitary.app.removeTrustedOrigin(origin), ORIGIN);
      await expect(written()).toHaveCount(0);
      await expect(threadLink()).toHaveCount(0);
      await expect(cardBody(page, TITLE).locator("body")).toContainText(WRITTEN);
      await page.evaluate((origin) => window.infinitary.app.addTrustedOrigin(origin), ORIGIN);
      await expect(written()).toHaveCount(1);
      await expect(threadLink()).toHaveCount(1);
    });

    await test.step("the list survives a restart, the keyboard cursor opens the link, and Remove refuses it again", async () => {
      await launched.close();
      launched = await launchApp({
        userDataDir,
        withMockProvider: true,
        gpuBenchmarking: true,
        keys: "vim",
      });
      page = launched.page;
      await recordOpens(launched);
      await showCard(page, TITLE);
      await pressPointer(page, link());
      await expect.poll(() => opened(launched)).toEqual([LINK]);
      await focusOn(shownEntry(page));
      await pressWindowKey(launched.app, "w");
      await expect(cardBody(page, TITLE).locator("[data-inf-cursor]")).toBeVisible();
      await pressWindowKey(launched.app, "Enter");
      await expect.poll(() => opened(launched)).toEqual([LINK, LINK]);
      await openSettings();
      await page.getByRole("button", { name: `Remove ${ORIGIN}` }).click();
      await expect(list().locator("[data-private-sites-empty]")).toBeVisible();
      await closeSettings();
      await pressPointer(page, link());
      await expect(refusedNotice()).toHaveAttribute("data-refused-href", LINK);
      expect(await opened(launched)).toEqual([LINK, LINK]);
    });
  } finally {
    await launched.close();
  }
});
