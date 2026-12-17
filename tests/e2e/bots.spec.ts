import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { BotStore } from "../../src/core/bots/botStore";
import { Scheduler } from "../../src/core/orchestrator/scheduler";
import { appPathsFor } from "../../src/core/paths";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { ScheduleStore } from "../../src/core/storage/scheduleStore";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import botsManifest from "../../src/panels/bots/manifest.json" with { type: "json" };
import * as words from "../../src/panels/bots/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { panelBody } from "./frames";
import { leaveSettings } from "./handoverCards";
import { launchApp } from "./launch";
import { shownPanelCardBody } from "./panelCards";
import { heroShot, regionShot, windowShot } from "./pictures";
import {
  BOT_FIRST_ANSWER,
  BOT_FIRST_WORDS,
  BOT_SECOND_ANSWER,
  BOT_SECOND_WORDS,
  botChat,
} from "./scenarios/botChat";
import { settingsSection } from "./settings";
import { clickInBody } from "./stack";
import { pressKey, pressKeyTakingFrame } from "./windowKeys";

/**
 * Bots (docs/bots.md), the captain's ask for "an insights bot" that lives on
 * a computer of theirs, built as the approved plan's Bots panel and page.
 *
 * - Promised result: with a bot saved, the Bots panel sits on the right rail
 *   under Tasks with a row per bot; a click or Enter opens the bot's page,
 *   whose Chat, Memory and Triggers tabs the arrow keys move between; Memory
 *   shows the memory folder's files, or says the folder is missing; Triggers
 *   opens Settings → Automation at the rule; words typed into Chat start the
 *   bot's one standing conversation, later words go into that same
 *   conversation, and each answer shows in the chat.
 * - Data: two bots saved through the core's own `BotStore` before the launch,
 *   one following the bundled Lessons runbook with a memory folder holding
 *   two files and one rule, one with no folder yet and a run whose card waits
 *   for the captain; the rule saved through the core's own `Scheduler`, weeks
 *   away so it never fires here, and the card through the core's own
 *   `CardStore`. A second launch with no bot saved.
 * - Completion signal: the panel's rows and their waiting count, the page's
 *   panes and Needs you, the Settings sheet and the chat's lines; the bot's
 *   kept chat after close.
 * - Platform prerequisites: none beyond the hermetic launcher.
 * - Shared resources: none; its own userData and HOME, and its own stand-in
 *   model whose answers come from `scenarios/botChat.ts`.
 */

const PANEL = "bots";
const RULE_NAME = "Daily sweep";
/** The computer the bots live on, named so the rows and pictures read the same on every machine. */
const HOME_NAME = "Studio";
const MEMORY_FILE = "findings.md";
const MEMORY_LINE = "Learners stop at the fractions quiz's third question.";
const MEMORY_TEXT = `# Findings\n\n${MEMORY_LINE}\n`;
const RELEASE_RUN = "t-release-run";
const RELEASE_CARD = "card-release-numbers";
const RELEASE_CARD_TITLE = "Share the release numbers with the team?";

const INSIGHTS = {
  id: "insights",
  name: "Insights",
  purpose: "Watch how learners use the lessons and say what changed.",
  // A bundled runbook, on in a fresh profile, so the chat's task is served its skill.
  runbook: "lessons",
  memory: "bots/insights",
  computer: "this-mac",
};
const RELEASES = {
  id: "releases",
  name: "Releases",
  purpose: "Read each release's numbers the day after it ships.",
  runbook: "release-check",
  memory: "bots/releases",
  computer: "this-mac",
};

/** One task in the backlog, so the Tasks panel shows and the Bots panel has a neighbour to sit under. */
function seedBacklog(db: ReturnType<typeof openDatabase>): void {
  seedTask(new TaskService({ db, strict: true }), {
    id: "t-newsletter",
    title: "Write the spring newsletter",
    status: "queued",
    startPolicy: "on-request",
  });
}

/** A run of the Releases bot whose crewmate put up a card that waits for the captain. */
function seedWaitingRun(db: ReturnType<typeof openDatabase>): void {
  seedTask(new TaskService({ db, strict: true }), {
    id: RELEASE_RUN,
    title: "Releases: Release check",
    status: "idle",
    startPolicy: "on-request",
  });
  new CardStore(db).upsert({
    id: RELEASE_CARD,
    taskId: RELEASE_RUN,
    author: "crewmate",
    title: RELEASE_CARD_TITLE,
    meta: "crewmate",
    body: "<p>Downloads rose by a tenth the day after the release.</p>",
    priority: 0,
    actions: [
      { id: "share", label: "Share them", default: true },
      { id: "keep", label: "Keep them here" },
    ],
    status: "ready",
    createdAt: Date.now(),
  });
}

function seed(): { userDataDir: string; ruleId: string } {
  const userDataDir = scratchDir("infinitary-e2e-bots-");
  const db = openDatabase(userDataDir);
  seedBacklog(db);
  seedWaitingRun(db);
  const scheduler = new Scheduler({
    store: new ScheduleStore(db),
    notify: () => null,
    broadcastEvent: () => {},
  });
  const later = Date.now() + 28 * 24 * 60 * 60_000;
  const ruleId = scheduler.create(
    { kind: "once", at: later },
    "Sweep yesterday's learner sessions.",
    true,
    RULE_NAME,
  ).id;
  db.close();
  const store = new BotStore(join(userDataDir, "bots"));
  const createdAt = Date.now();
  store.put({ ...INSIGHTS, createdAt, rules: [ruleId], retiring: [], runs: [], waiting: [] });
  store.put({
    ...RELEASES,
    createdAt,
    rules: [],
    retiring: [],
    runs: [
      {
        task: RELEASE_RUN,
        rule: ruleId,
        memory: RELEASES.memory,
        runbook: RELEASES.runbook,
        skills: [RELEASES.runbook],
      },
    ],
    waiting: [],
  });
  const memory = join(appPathsFor(userDataDir).personalWorkspaceDir, INSIGHTS.memory);
  mkdirSync(join(memory, "weeks"), { recursive: true });
  writeFileSync(join(memory, MEMORY_FILE), MEMORY_TEXT);
  writeFileSync(join(memory, "weeks", "2026-50.md"), "Eleven learners stopped this week.\n");
  return { userDataDir, ruleId };
}

const botRow = (page: Page, id: string) =>
  panelBody(page, PANEL).locator(`[data-bot-row="${id}"] button`);
const botPage = (page: Page, id: string) =>
  shownPanelCardBody(page, PANEL, `bot:${id}`).locator(`[data-bot-page="${id}"]`);

test("the Bots panel lists each bot, opens its page by click or Enter, and its chat keeps one conversation", async () => {
  test.setTimeout(4 * 60_000);
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  const { userDataDir, ruleId } = seed();
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [botChat],
    env: { INFINITARY_DEVICE_NAME: HOME_NAME },
  });
  const { page } = launched;
  try {
    const panel = page.locator(`[data-side-panel="${PANEL}"]`);
    await expect(panel).toBeAttached({ timeout: 30_000 });

    await test.step("the panel sits under Tasks with a row per bot", async () => {
      // Each panel's own header, drawn whether the panel is open or folded.
      const tasksHeader = page.locator('[data-side-panel="now"] header');
      const botsHeader = panel.locator("header");
      await expect(tasksHeader).toBeVisible();
      await expect(botsHeader).toBeVisible();
      const [tasksBox, botsBox] = await Promise.all([
        tasksHeader.boundingBox(),
        botsHeader.boundingBox(),
      ]);
      expect(botsBox?.y ?? 0).toBeGreaterThan(tasksBox?.y ?? Number.POSITIVE_INFINITY);
      if ((await panel.getAttribute("data-side-panel-collapsed")) !== null)
        await panel.getByRole("button", { name: `Expand ${botsManifest.title}` }).click();
      await expect(panel).not.toHaveAttribute("data-side-panel-collapsed", "");
      await expect(botRow(page, "insights")).toContainText(INSIGHTS.name);
      await expect(botRow(page, "insights")).toContainText(HOME_NAME);
      await expect(botRow(page, "releases")).toContainText(RELEASES.name);
      // The Releases run's one open card: the row says one waits, and the bot waits for the captain.
      await expect(botRow(page, "releases")).toContainText(
        words.botsPanelRowTrailing({ computer: HOME_NAME, count: 1 }),
      );
      await expect(panelBody(page, PANEL).locator('[data-bot-row="releases"]')).toHaveAttribute(
        "data-bot-status",
        "waiting",
      );
      await expect(botRow(page, "insights")).not.toContainText(
        words.botsPanelRowTrailing({ computer: HOME_NAME, count: 1 }),
      );
      if (evidence) await regionShot(panel, join(evidence, "bots-panel-after.png"));
    });

    await test.step("Enter opens a bot's page, whose Chat lists the card that waits, and Memory says its folder is missing", async () => {
      await pressKey(botRow(page, "releases"), "Enter");
      const releases = botPage(page, "releases");
      await expect(releases).toBeVisible();
      const needs = releases.locator("[data-bot-need]");
      await expect(needs).toHaveCount(1);
      await expect(releases.locator(`[data-bot-need="${RELEASE_CARD}"]`)).toContainText(
        RELEASE_CARD_TITLE,
      );
      if (evidence) await windowShot(page, join(evidence, "bot-page-needs-after.png"));
      const chatTab = releases.locator('[data-bot-tab="chat"]');
      await pressKey(chatTab, "ArrowRight");
      await expect(releases.locator('[data-bot-tab="memory"]')).toBeFocused();
      await expect(releases.locator('[data-bot-pane="memory"]')).toContainText(
        words.botsPanelMemoryMissing(),
      );
    });

    await test.step("a click opens another bot's page; Memory lists its files and shows one", async () => {
      await clickInBody(botRow(page, "insights"));
      const insights = botPage(page, "insights");
      await expect(insights).toBeVisible();
      await clickInBody(insights.locator('[data-bot-tab="memory"]'));
      const memory = insights.locator('[data-bot-pane="memory"]');
      await expect(memory.locator("[data-bot-file]")).toHaveCount(2);
      await clickInBody(memory.locator(`[data-bot-file="${MEMORY_FILE}"] button`));
      await expect(memory.locator("pre")).toContainText(MEMORY_LINE);
      if (evidence) await windowShot(page, join(evidence, "bot-page-memory-after.png"));
    });

    await test.step("Triggers lists the bot's rule, and Enter opens it in Settings → Automation", async () => {
      const insights = botPage(page, "insights");
      await pressKey(insights.locator('[data-bot-tab="memory"]'), "ArrowRight");
      const trigger = insights.locator(`[data-bot-trigger="${ruleId}"] button`);
      await expect(trigger).toContainText(RULE_NAME);
      if (evidence) await windowShot(page, join(evidence, "bot-page-triggers-after.png"));
      await pressKeyTakingFrame(trigger, "Enter");
      const automation = settingsSection(page, "automation");
      await expect(automation).toBeVisible();
      await expect(automation.locator(`[data-automation-sheet="${ruleId}"]`)).toBeVisible();
      await leaveSettings(page);
    });

    await test.step("words typed into Chat start its conversation, and its answer shows there", async () => {
      await clickInBody(botRow(page, "insights"));
      const insights = botPage(page, "insights");
      await clickInBody(insights.locator('[data-bot-tab="chat"]'));
      const box = insights.locator("[data-bot-message]");
      await box.fill(BOT_FIRST_WORDS);
      await pressKey(box, "Enter");
      const lines = insights.locator("[data-bot-line]");
      await expect(insights.locator('[data-bot-line="captain"]').first()).toContainText(
        BOT_FIRST_WORDS,
      );
      await expect(insights.locator('[data-bot-line="bot"]').first()).toContainText(
        BOT_FIRST_ANSWER,
        { timeout: 90_000 },
      );
      await expect(lines).toHaveCount(2);
    });

    await test.step("later words go into the same conversation", async () => {
      const insights = botPage(page, "insights");
      const box = insights.locator("[data-bot-message]");
      await box.fill(BOT_SECOND_WORDS);
      await pressKey(box, "Enter");
      await expect(insights.locator('[data-bot-line="bot"]').nth(1)).toContainText(
        BOT_SECOND_ANSWER,
        { timeout: 90_000 },
      );
      await expect(insights.locator("[data-bot-line]")).toHaveCount(4);
      if (evidence) {
        await windowShot(page, join(evidence, "bot-page-chat-after.png"));
        await heroShot(launched.app, page, {
          region: page.locator('[data-panel-card="bots/bot:insights"]'),
          anchors: [panel],
          name: "bots",
        });
      }
    });
  } finally {
    await launched.close();
  }

  // One standing conversation took both messages: the bot keeps one chat task.
  const kept = new BotStore(join(userDataDir, "bots"));
  expect(kept.get("insights")?.chat?.task).toBeTruthy();
  expect(kept.chat("insights").map((line) => [line.from, line.text])).toEqual([
    ["captain", BOT_FIRST_WORDS],
    ["bot", BOT_FIRST_ANSWER],
    ["captain", BOT_SECOND_WORDS],
    ["bot", BOT_SECOND_ANSWER],
  ]);
});

test("with no bot saved, the Bots panel does not show", async () => {
  const userDataDir = scratchDir("infinitary-e2e-no-bots-");
  const db = openDatabase(userDataDir);
  seedBacklog(db);
  db.close();
  const launched = await launchApp({ userDataDir });
  try {
    await expect(launched.page.locator('[data-side-panel="now"]')).toBeAttached({
      timeout: 30_000,
    });
    await expect(launched.page.locator(`[data-side-panel="${PANEL}"]`)).toHaveCount(0);
  } finally {
    await launched.close();
  }
});
