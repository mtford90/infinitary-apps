import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { TaskDetail } from "@shared/tasks";
import { threadBrowserReview } from "../../src/core/orchestrator/captainWakes";
import * as m from "../../src/shared/i18n/messages.generated";
import { RETURN_CONTROL_LABEL } from "../../src/shared/taskBrowser";
import { cardBody, cardBodyElement } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { promptInput } from "./prompt";
import { providerMessages } from "./providerRequest";
import {
  browserReview,
  MOCK_REVIEW_BUTTON,
  MOCK_REVIEW_CARD_TITLE,
  MOCK_REVIEW_FINAL_REPORT,
  MOCK_REVIEW_FINISH,
  MOCK_REVIEW_HANDOFF,
  MOCK_REVIEW_HANDOFF_ACTION,
  MOCK_REVIEW_HANDOFF_ANSWER,
  MOCK_REVIEW_HANDOFF_TITLE,
  MOCK_REVIEW_OPENED_REPORT,
  MOCK_REVIEW_RAISE,
  MOCK_REVIEW_RAISED_ANSWER,
  MOCK_REVIEW_RAISED_TITLE,
  MOCK_REVIEW_RETURNED_REPORT,
  MOCK_REVIEW_ROUND_ANSWER,
  MOCK_REVIEW_ROUNDS,
  reviewPicks,
  TASK_BROWSER_REVIEW_MARKER,
} from "./scenarios/browserReview";
import { SHOWN_ENTRY, showCard, shownCard } from "./stack";
import { closeSite, stopTaskBrowsers, browserView as view } from "./taskBrowser";
import { focusOn, pressKey, runFromSearch } from "./windowKeys";

/**
 * Review together beside a task's page (docs/task-browser.md, "Reviewing
 * together"; INFI-177's plan, part pin-review-chat): the captain keeps one
 * crewmate card and its thread beside the page across rounds, while cards
 * the task raises meanwhile wait on the stack, a request to take the
 * browser over docks by its own rule and gives the column back, and the
 * card's Finish review choice ends in the crewmate's report. The crewmate
 * is the mock provider's `browserReview` scenario; the page is served here.
 */

const PAGE = `<!doctype html><html><head><title>Sign up</title><style>body{background:rgb(43,138,62);color:white;font-family:sans-serif}</style></head><body><h1>Sign up</h1><label>Name <input id="name"></label><button>Send</button></body></html>`;
/** Words the captain leaves unsent in the column's field while a new card arrives. */
const DRAFT = "Also the label could be";

async function servePage() {
  const site = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  return { site, url: `http://127.0.0.1:${(site.address() as AddressInfo).port}/` };
}

function taskDetail(page: Page, title: string): Promise<TaskDetail | null> {
  return page.evaluate(async (wanted) => {
    const row = (await window.infinitary.tasks.board()).tasks.find((task) => task.title === wanted);
    return row ? window.infinitary.tasks.detail(row.id) : null;
  }, title);
}

const cardTitled = async (page: Page, title: string) =>
  (await page.evaluate(() => window.infinitary.cards.list())).find((card) => card.title === title);

/** Commissions the review task and opens its page from the review card's Try it. */
async function openReview(page: Page, title: string) {
  await promptInput(page).fill(`${SPAWN_PROMPT_MARKER} ${title}`);
  await promptInput(page).press("Enter");
  await expect
    .poll(async () => (await taskDetail(page, title))?.outcome ?? "", { timeout: 90_000 })
    .toContain(MOCK_REVIEW_OPENED_REPORT);
  const task = (await taskDetail(page, title)) as TaskDetail;
  await showCard(page, MOCK_REVIEW_CARD_TITLE);
  const review = await cardTitled(page, MOCK_REVIEW_CARD_TITLE);
  await page
    .locator(`${SHOWN_ENTRY} [data-card-attachment="browser"]`)
    .getByRole("button", { name: MOCK_REVIEW_BUTTON })
    .click();
  const column = view(page, task.id).locator("[data-browser-request]");
  await expect(column).toHaveAttribute("data-browser-request", review?.id ?? "");
  return { task, reviewId: review?.id ?? "", column };
}

const reviewSwitch = (column: Locator) => column.locator("[data-browser-review] [role=switch]");

/** The review card's Finish review choice, in the shown card's footer under its thread. */
const finishButton = (page: Page) =>
  page.locator(SHOWN_ENTRY).getByRole("button", { name: MOCK_REVIEW_FINISH, exact: true });

/**
 * With a thread the column's card scrolls in 40% of it, and a frame scrolled
 * out of sight is not drawn, so the reader scrolls the card's body into view.
 */
async function readColumnBody(column: Locator, words: string): Promise<void> {
  await cardBodyElement(column, MOCK_REVIEW_CARD_TITLE).scrollIntoViewIfNeeded();
  await expect(cardBody(column, MOCK_REVIEW_CARD_TITLE).locator("body")).toContainText(words, {
    timeout: 30_000,
  });
}

test("Review together keeps one card and its thread beside the page across rounds, and new cards wait", async () => {
  test.setTimeout(420_000);
  const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  const launched: LaunchedApp = await launchApp({
    withMockProvider: true,
    scenarios: [browserReview],
  });
  const { page, app } = launched;
  const { site, url } = await servePage();
  const shoot = async (target: Locator, name: string): Promise<void> => {
    await page.mouse.move(1, 1);
    if (evidence) await target.screenshot({ path: join(evidence, name) });
  };
  try {
    await resizeWindow(app, page, { width: 1280, height: 900 });
    const title = `${TASK_BROWSER_REVIEW_MARKER}${url}`;
    const { task, reviewId, column } = await openReview(page, title);
    const field = column.locator("[data-card-reply] textarea");
    const thread = column.locator("[data-card-thread]");
    const readRevision = (words: string) => readColumnBody(column, words);

    await test.step("Review together starts off, and command search and the keys switch it", async () => {
      await expect(reviewSwitch(column)).toHaveAttribute("aria-checked", "false");
      await expect(column.locator("[data-browser-review-note]")).toHaveCount(0);
      await runFromSearch(app, page, "browser.review-together");
      await expect(reviewSwitch(column)).toHaveAttribute("aria-checked", "true");
      await focusOn(reviewSwitch(column));
      await pressKey(reviewSwitch(column), "Enter");
      await expect(reviewSwitch(column)).toHaveAttribute("aria-checked", "false");
      await pressKey(reviewSwitch(column), "Space");
      await expect(reviewSwitch(column)).toHaveAttribute("aria-checked", "true");
      await expect(column.locator("[data-browser-review-note]")).toHaveText(
        m.cardBrowserReviewTogetherOn(),
      );
      await shoot(view(page, task.id), "after-review-on.png");
    });

    await test.step("three rounds revise the one card, a correction sent while the last still runs", async () => {
      await field.fill(MOCK_REVIEW_ROUNDS[0]);
      await field.press("Enter");
      await readRevision(MOCK_REVIEW_ROUNDS[0]);
      // The stand-in keeps the second round's answer back while the third goes.
      await field.fill(MOCK_REVIEW_ROUNDS[1]);
      await field.press("Enter");
      await expect(thread).toContainText(MOCK_REVIEW_ROUNDS[1]);
      await expect(column.locator("[data-thread-working]")).toBeVisible({ timeout: 30_000 });
      await field.fill(MOCK_REVIEW_ROUNDS[2]);
      await field.press("Enter");
      await expect(thread).toContainText(MOCK_REVIEW_ROUNDS[2]);
      await shoot(view(page, task.id), "after-two-waiting.png");
      launched.mockProvider?.releaseThreadAnswer();
      await readRevision(MOCK_REVIEW_ROUNDS[2]);
      await expect(thread).toContainText(MOCK_REVIEW_ROUND_ANSWER);
      await expect(column).toHaveAttribute("data-browser-request", reviewId);
      // Every line sent is in the card's thread, and the latest is answered.
      const said = await page.evaluate((id) => window.infinitary.cards.thread(id), reviewId);
      const texts = said.messages.map((message) => message.text);
      for (const round of MOCK_REVIEW_ROUNDS) expect(texts).toContain(round);
      await expect
        .poll(async () => (await cardTitled(page, MOCK_REVIEW_CARD_TITLE))?.awaiting ?? null, {
          timeout: 30_000,
        })
        .toBeNull();
      await expect(column.locator("[data-thread-working]")).toHaveCount(0, { timeout: 30_000 });
      await shoot(view(page, task.id), "after-three-rounds.png");
    });

    await test.step("a card the task raises mid-draft waits unseen on the stack, leaving the field, its focus and To", async () => {
      await field.fill(MOCK_REVIEW_RAISE);
      await field.press("Enter");
      await field.fill(DRAFT);
      await expect(field).toBeFocused();
      await expect
        .poll(async () => (await cardTitled(page, MOCK_REVIEW_RAISED_TITLE))?.id ?? "", {
          timeout: 30_000,
        })
        .not.toBe("");
      await expect(thread).toContainText(MOCK_REVIEW_RAISED_ANSWER, { timeout: 30_000 });
      await expect(column).toHaveAttribute("data-browser-request", reviewId);
      await expect(field).toHaveValue(DRAFT);
      await expect(field).toBeFocused();
      await expect(view(page, task.id).locator("[data-browser-to]")).toHaveAttribute(
        "data-browser-to",
        "card",
      );
      expect((await cardTitled(page, MOCK_REVIEW_RAISED_TITLE))?.seen).toBeFalsy();
      await shoot(view(page, task.id), "after-new-card-waits.png");
      await field.fill("");
    });

    await test.step("To moves to the crewmate and back, and a narrow window folds to the review's line", async () => {
      const to = view(page, task.id).locator("[data-browser-to]");
      await runFromSearch(app, page, "browser.to-crewmate");
      await expect(to).toHaveAttribute("data-browser-to", "crewmate");
      await runFromSearch(app, page, "browser.to-card");
      await expect(to).toHaveAttribute("data-browser-to", "card");
      await expect(column).toHaveAttribute("data-browser-request", reviewId);
      await resizeWindow(app, page, { width: 960, height: 900 });
      const folded = view(page, task.id).locator("[data-browser-request-folded]");
      await expect(folded).toHaveAttribute("data-browser-request", reviewId);
      await resizeWindow(app, page, { width: 1280, height: 900 });
      await expect(view(page, task.id).locator("[data-browser-request-column]")).toHaveAttribute(
        "data-browser-request-column",
        reviewId,
      );
    });

    await test.step("a request to take the browser docks by its own rule, and Return control gives the column back to the review", async () => {
      await field.fill(MOCK_REVIEW_HANDOFF);
      await field.press("Enter");
      await expect(thread).toContainText(MOCK_REVIEW_HANDOFF_ANSWER, { timeout: 30_000 });
      await expect
        .poll(async () => (await cardTitled(page, MOCK_REVIEW_HANDOFF_TITLE))?.id ?? "", {
          timeout: 30_000,
        })
        .not.toBe("");
      // Standing, it does not take the column the review holds.
      await expect(column).toHaveAttribute("data-browser-request", reviewId);
      const request = await cardTitled(page, MOCK_REVIEW_HANDOFF_TITLE);
      await showCard(page, MOCK_REVIEW_HANDOFF_TITLE);
      await shownCard(page, MOCK_REVIEW_HANDOFF_TITLE)
        .getByRole("button", { name: MOCK_REVIEW_HANDOFF_ACTION })
        .click();
      await expect(view(page, task.id)).toHaveAttribute("data-browser-state", "captain");
      await expect(column).toHaveAttribute("data-browser-request", request?.id ?? "");
      await shoot(view(page, task.id), "after-request-docked.png");
      await view(page, task.id)
        .locator("[data-browser-chrome]")
        .getByRole("button", { name: RETURN_CONTROL_LABEL })
        .click();
      await expect(column).toHaveAttribute("data-browser-request", reviewId, { timeout: 30_000 });
      await expect(reviewSwitch(column)).toHaveAttribute("aria-checked", "true");
      for (const round of MOCK_REVIEW_ROUNDS) await expect(thread).toContainText(round);
      await expect
        .poll(async () => (await taskDetail(page, title))?.outcome ?? "", { timeout: 30_000 })
        .toContain(MOCK_REVIEW_RETURNED_REPORT);
    });

    await test.step("Hide and the card's door bring the review back with its thread", async () => {
      await view(page, task.id).getByRole("button", { name: "Hide" }).click();
      await expect(view(page, task.id)).toBeHidden();
      // The card raised meanwhile is still there to read, and reading it marks it seen.
      await showCard(page, MOCK_REVIEW_RAISED_TITLE);
      await expect
        .poll(async () => (await cardTitled(page, MOCK_REVIEW_RAISED_TITLE))?.seen ?? false)
        .toBe(true);
      await showCard(page, MOCK_REVIEW_CARD_TITLE);
      await page
        .locator(`${SHOWN_ENTRY} [data-card-attachment="browser"]`)
        .getByRole("button", { name: MOCK_REVIEW_BUTTON })
        .click();
      await expect(column).toHaveAttribute("data-browser-request", reviewId);
      await expect(reviewSwitch(column)).toHaveAttribute("aria-checked", "true");
      for (const round of MOCK_REVIEW_ROUNDS) await expect(thread).toContainText(round);
    });

    await test.step("Finish review on the card reaches the crewmate, whose report holds the final picks", async () => {
      await column.locator("[data-browser-card-back]").click();
      await expect(shownCard(page, MOCK_REVIEW_CARD_TITLE)).toBeVisible();
      await finishButton(page).click();
      await expect
        .poll(async () => (await taskDetail(page, title))?.outcome ?? "", { timeout: 60_000 })
        .toContain(`${MOCK_REVIEW_FINAL_REPORT} ${reviewPicks(MOCK_REVIEW_ROUNDS)}`);
    });

    await test.step("a reply under the review card served the crewmate the review guidance; one under the request did not", () => {
      const lines = (launched.mockProvider?.requestBodies() ?? []).flatMap((body) =>
        providerMessages(body).filter((message) => message.role === "user"),
      );
      const guided = lines.filter((line) => line.text.includes(threadBrowserReview()));
      expect(guided.length).toBeGreaterThan(0);
      expect(guided.every((line) => line.text.includes(`Card "${MOCK_REVIEW_CARD_TITLE}"`))).toBe(
        true,
      );
    });
  } finally {
    await stopTaskBrowsers(page).catch(() => undefined);
    await launched.close();
    await closeSite(site);
  }
});

// The pin is the window's own memory: after a restart the card's door opens
// the page again and docks the card with its whole thread and its choices.
test("after the app starts again on the same data, the review card's door docks it with its thread and choices", async () => {
  test.setTimeout(300_000);
  const { site, url } = await servePage();
  const provider = await startMockProvider({ scenarios: [browserReview] });
  let launched = await launchApp({ reuseMockProvider: provider });
  try {
    await resizeWindow(launched.app, launched.page, { width: 1280, height: 900 });
    const title = `${TASK_BROWSER_REVIEW_MARKER}${url}`;
    const { reviewId, column } = await openReview(launched.page, title);
    await runFromSearch(launched.app, launched.page, "browser.review-together");
    const field = column.locator("[data-card-reply] textarea");
    await field.fill(MOCK_REVIEW_ROUNDS[0]);
    await field.press("Enter");
    await readColumnBody(column, MOCK_REVIEW_ROUNDS[0]);

    const { userDataDir, homeDir } = launched;
    await launched.close();
    launched = await launchApp({ reuseMockProvider: provider, userDataDir, homeDir });
    const { page } = launched;
    await resizeWindow(launched.app, page, { width: 1280, height: 900 });
    await showCard(page, MOCK_REVIEW_CARD_TITLE);
    await page
      .locator(`${SHOWN_ENTRY} [data-card-attachment="browser"]`)
      .getByRole("button", { name: MOCK_REVIEW_BUTTON })
      .click();
    const task = (await taskDetail(page, title)) as TaskDetail;
    const again = view(page, task.id).locator("[data-browser-request]");
    await expect(again).toHaveAttribute("data-browser-request", reviewId);
    await expect
      .poll(async () => (await taskDetail(page, title))?.browser)
      .toMatchObject({ state: "open", url });
    const thread = again.locator("[data-card-thread]");
    await expect(thread).toContainText(MOCK_REVIEW_ROUNDS[0]);
    await expect(thread).toContainText(MOCK_REVIEW_ROUND_ANSWER);
    await readColumnBody(again, MOCK_REVIEW_ROUNDS[0]);
    await expect(reviewSwitch(again)).toHaveAttribute("aria-checked", "false");
    await again.locator("[data-browser-card-back]").click();
    await expect(shownCard(page, MOCK_REVIEW_CARD_TITLE)).toBeVisible();
    await expect(finishButton(page)).toBeEnabled();
  } finally {
    await stopTaskBrowsers(launched.page).catch(() => undefined);
    await launched.close();
    await provider.close();
    await closeSite(site);
  }
});
