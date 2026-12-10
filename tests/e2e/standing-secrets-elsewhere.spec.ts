import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { type ElectronApplication, expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { SECRET_APPROVAL_CARD_WORDS } from "../../src/shared/secrets";
import { placedTaskFolders } from "../../src/shared/work";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { readSavedData } from "./savedData";
import { savedText } from "./savedText";
import {
  alwaysFollowsElsewhere,
  DEPLOYED,
  MONDAY_GOAL,
  TUESDAY_GOAL,
} from "./scenarios/alwaysFollowsElsewhere";
import type { SecretsJourneyGlobal } from "./secretsHarness";
import { showCard, shownCard } from "./stack";
import { pressKey } from "./windowKeys";
import {
  ask,
  homeAndComputer,
  MINI,
  projectWithOrigin,
  stopHomesAndComputers,
} from "./workComputerSecrets";

test.afterEach(stopHomesAndComputers);

const secretsView = (app: ElectronApplication) =>
  app.evaluate(() =>
    (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(({ services }) =>
      services.secrets.view(),
    ),
  );

// INFI-7: standing approval reaches a compatible work computer without replay or public output.
test("a standing approval delivers privately once to a later remote task", async () => {
  test.setTimeout(300_000);
  const token = "invented-remote-standing-token";
  const ran = join(realpathSync(scratchDir("standing-elsewhere-ran-")), "ran");
  const deploy = `[ "$DEPLOY_KEY" = '${token}' ] && echo "$1" >> '${ran}' && printf '%s' "$DEPLOY_KEY"\n`;
  const {
    app: launched,
    deviceId,
    dataDir,
  } = await homeAndComputer([alwaysFollowsElsewhere("website-deploy")]);
  const { app, page, userDataDir } = launched;
  await app.evaluate(async () => {
    return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
      await (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets.put({
        ref: "website-deploy",
        label: "Website deployment",
        environment: "Staging",
        value: "invented-remote-standing-token",
        expectedVersion: 0,
        expectedRevision: null,
      });
    });
  });
  const { repo } = await page.evaluate(
    async ({ path, device }) => {
      const result = await window.infinitary.repos.setup({ kind: "adopt", path, name: "website" });
      await window.infinitary.devices.runsOn(result.repo.id, device);
      return result;
    },
    { path: projectWithOrigin({ "deploy.sh": deploy }), device: deviceId },
  );
  const spawn = (title: string, goal: string, words: string) =>
    ask(launched, words, [
      {
        name: "spawn_crewmate",
        args: {
          title,
          goal,
          user_words: words,
          repo_id: repo.id,
          shape: { skipped_plan_because: "One protected deploy" },
        },
      },
    ]);
  await spawn("First deploy", MONDAY_GOAL, "Deploy Monday's fixes from website.");
  const title = SECRET_APPROVAL_CARD_WORDS.titleProgram(
    ["Website deployment"],
    basename(realpathSync("/bin/sh")),
  );
  await expect.poll(() => secretsView(app).then((v) => v.uses.length), { timeout: 90_000 }).toBe(1);
  const first = (await secretsView(app)).uses[0];
  if (!first) throw new Error("The first request did not arrive.");
  await showCard(page, title);
  const card = shownCard(page, title);
  const body = cardBody(card, title);
  await pressKey(body.locator("[data-standing-control] summary"), "Enter");
  const select = body.locator('select[name="standing-choice"]');
  await expect(select).toHaveValue("");
  await select.selectOption(JSON.stringify([first.request, "website-deploy", "project"]));
  await pressKey(card.getByRole("button", { name: m.secretsStandingSave(), exact: true }), "Enter");
  await expect
    .poll(() =>
      secretsView(app).then((v) => v.history.find((h) => h.request === first.request)?.state),
    )
    .toBe("invalidated");
  expect(existsSync(ran)).toBe(false);
  await spawn("Second deploy", TUESDAY_GOAL, "Deploy Tuesday's fixes from website.");
  await expect
    .poll(
      () =>
        readSavedData(
          userDataDir,
          (db) =>
            (
              db.prepare("SELECT outcome FROM tasks WHERE title = ?").get("Second deploy") as
                | { outcome: string | null }
                | undefined
            )?.outcome,
        ),
      { timeout: 90_000 },
    )
    .toBe(DEPLOYED);
  expect(readFileSync(ran, "utf8")).toBe("--staging\n");
  const view = await secretsView(app);
  expect(view.history.filter((h) => h.state === "completed")).toMatchObject([
    { standing: true, computer: MINI },
  ]);
  expect(JSON.stringify(view)).not.toContain(token);
  const traffic = (launched.mockProvider?.requestBodies() ?? []).join("\n");
  expect(traffic).not.toContain(token);
  for (const { file, text } of savedText(userDataDir)) expect(text, file).not.toContain(token);
  const taskId = readSavedData(
    userDataDir,
    (db) =>
      (db.prepare("SELECT id FROM tasks WHERE title = ?").get("Second deploy") as { id: string })
        .id,
  );
  const sessionFiles = savedText(placedTaskFolders(join(dataDir, "tasks"), taskId).sessions).filter(
    ({ file }) => file.endsWith(".jsonl"),
  );
  expect(sessionFiles.length).toBeGreaterThan(0);
  for (const { file, text } of sessionFiles) expect(text, file).not.toContain(token);
  expect(
    await app.evaluate(() => (globalThis as SecretsJourneyGlobal).secretsJourney.confirmations),
  ).toBe(1);
});
