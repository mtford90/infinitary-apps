import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  writeSync,
} from "node:fs";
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
import type { SecretsJourney, SecretsJourneyGlobal } from "./secretsHarness";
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

type TakeHold = SecretsJourney & {
  takeHeld?: boolean;
  releaseTake?: () => void;
  takeResult?: unknown;
};

function releaseRecipient(gate: string, released: string): void {
  writeFileSync(released, "released\n");
  try {
    const fd = openSync(gate, constants.O_WRONLY | constants.O_NONBLOCK);
    try {
      writeSync(fd, "continue\ncontinue\n");
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENXIO") throw error;
  }
}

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
  const gate = join(realpathSync(scratchDir("standing-elsewhere-gate-")), "release");
  const released = `${gate}-released`;
  const finished = `${gate}-finished`;
  execFileSync("mkfifo", [gate]);
  const deploy = `[ "$DEPLOY_KEY" = '${token}' ] && exec 3<> '${gate}' && echo "$1" >> '${ran}' && trap 'echo done >> "${finished}"' EXIT && { [ -e '${released}' ] || /usr/bin/perl -e 'alarm 90; scalar(<STDIN>); alarm 0' <&3; } && printf '%s' "$DEPLOY_KEY"\n`;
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
  try {
    await spawn("First deploy", MONDAY_GOAL, "Deploy Monday's fixes from website.");
    const title = SECRET_APPROVAL_CARD_WORDS.titleProgram(
      ["Website deployment"],
      basename(realpathSync("/bin/sh")),
    );
    await expect
      .poll(() => secretsView(app).then((v) => v.uses.length), { timeout: 90_000 })
      .toBe(1);
    const first = (await secretsView(app)).uses[0];
    if (!first) throw new Error("The first request did not arrive.");
    await showCard(page, title);
    const card = shownCard(page, title);
    const body = cardBody(card, title);
    await pressKey(body.locator("[data-standing-control] summary"), "Enter");
    const select = body.locator('select[name="standing-choice"]');
    await expect(select).toHaveValue("");
    await select.selectOption(JSON.stringify([first.request, "website-deploy", "project"]));
    await pressKey(
      card.getByRole("button", { name: m.secretsStandingSave(), exact: true }),
      "Enter",
    );
    await expect
      .poll(() =>
        secretsView(app).then((v) => v.history.find((h) => h.request === first.request)?.state),
      )
      .toBe("invalidated");
    expect(existsSync(ran)).toBe(false);
    await spawn("Second deploy", TUESDAY_GOAL, "Deploy Tuesday's fixes from website.");
    let taskId: string | undefined;
    try {
      await expect.poll(() => existsSync(ran), { timeout: 90_000 }).toBe(true);
      taskId = readSavedData(
        userDataDir,
        (db) =>
          (
            db.prepare("SELECT id FROM tasks WHERE title = ?").get("Second deploy") as {
              id: string;
            }
          ).id,
      );
      const active = (await secretsView(app)).uses.find((entry) => entry.state === "executing");
      if (!active) throw new Error("The remote delivery was not active.");
      const again = await app.evaluate(
        (_electron, input) =>
          (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(({ services }) =>
            services.secrets.take(input.context, input.request, "repeat-standing-delivery"),
          ),
        {
          context: { task: taskId, computer: { id: deviceId, label: MINI } },
          request: active.request,
        },
      );
      expect(again).toEqual({ state: "taken" });
      expect(readFileSync(ran, "utf8")).toBe("--staging\n");
    } finally {
      releaseRecipient(gate, released);
      if (existsSync(ran)) {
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
          .not.toBeNull();
      }
    }
    expect(taskId).toBeDefined();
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
    const sessionFiles = savedText(
      placedTaskFolders(join(dataDir, "tasks"), taskId as string).sessions,
    ).filter(({ file }) => file.endsWith(".jsonl"));
    expect(sessionFiles.length).toBeGreaterThan(0);
    for (const { file, text } of sessionFiles) expect(text, file).not.toContain(token);
    expect(
      await app.evaluate(() => (globalThis as SecretsJourneyGlobal).secretsJourney.confirmations),
    ).toBe(1);
  } finally {
    releaseRecipient(gate, released);
    const lines = (path: string) =>
      existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).length : 0;
    await expect.poll(() => lines(ran) - lines(finished), { timeout: 90_000 }).toBe(0);
  }
});

// INFI-7: a standing decision removed before a remote take cannot deliver its secret.
test("removing standing approval blocks a remote delivery already waiting to be taken", async () => {
  test.setTimeout(300_000);
  const token = "invented-revocation-token";
  const ran = join(realpathSync(scratchDir("standing-revoked-elsewhere-")), "ran");
  const { app: launched, deviceId } = await homeAndComputer([
    alwaysFollowsElsewhere("website-deploy"),
  ]);
  const { app, page } = launched;
  try {
    await app.evaluate(() =>
      (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(({ services }) =>
        services.secrets.put({
          ref: "website-deploy",
          label: "Website deployment",
          environment: "Staging",
          value: "invented-revocation-token",
          expectedVersion: 0,
          expectedRevision: null,
        }),
      ),
    );
    const { repo } = await page.evaluate(
      async ({ path, device }) => {
        const result = await window.infinitary.repos.setup({
          kind: "adopt",
          path,
          name: "website",
        });
        await window.infinitary.devices.runsOn(result.repo.id, device);
        return result;
      },
      {
        path: projectWithOrigin({
          "deploy.sh": `[ "$DEPLOY_KEY" = '${token}' ] && echo ran >> '${ran}'\n`,
        }),
        device: deviceId,
      },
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
    await expect
      .poll(() => secretsView(app).then((view) => view.uses.length), { timeout: 90_000 })
      .toBe(1);
    const first = (await secretsView(app)).uses[0];
    if (!first) throw new Error("No first request.");
    await showCard(page, title);
    const card = shownCard(page, title);
    const body = cardBody(card, title);
    await pressKey(body.locator("[data-standing-control] summary"), "Enter");
    await body
      .locator('select[name="standing-choice"]')
      .selectOption(JSON.stringify([first.request, "website-deploy", "project"]));
    await pressKey(
      card.getByRole("button", { name: m.secretsStandingSave(), exact: true }),
      "Enter",
    );
    await expect
      .poll(() =>
        secretsView(app).then(
          (view) => view.history.find((item) => item.request === first.request)?.state,
        ),
      )
      .toBe("invalidated");
    await app.evaluate(() => {
      const fixture = (globalThis as SecretsJourneyGlobal).secretsJourney as TakeHold;
      const settings = fixture.core.services.secrets;
      const take = settings.take.bind(settings);
      settings.take = async (...args) => {
        fixture.takeHeld = true;
        await new Promise<void>((resolve) => {
          fixture.releaseTake = resolve;
        });
        const result = await take(...args);
        fixture.takeResult = result;
        return result;
      };
    });
    await spawn("Second deploy", TUESDAY_GOAL, "Deploy Tuesday's fixes from website.");
    await expect
      .poll(
        () =>
          app.evaluate(
            () => ((globalThis as SecretsJourneyGlobal).secretsJourney as TakeHold).takeHeld,
          ),
        { timeout: 90_000 },
      )
      .toBe(true);
    const removed = await app.evaluate(() =>
      (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
        const proposed = await services.secrets.action({ kind: "save-rules", rules: [] });
        if (!proposed.question) throw new Error("No removal confirmation.");
        return services.secrets.action({ kind: "answer", pass: proposed.question.confirm.pass });
      }),
    );
    expect(removed.rules).toEqual([]);
    await app.evaluate(() =>
      ((globalThis as SecretsJourneyGlobal).secretsJourney as TakeHold).releaseTake?.(),
    );
    await expect
      .poll(
        () =>
          app.evaluate(
            () => ((globalThis as SecretsJourneyGlobal).secretsJourney as TakeHold).takeResult,
          ),
        { timeout: 30_000 },
      )
      .toEqual({ state: "invalidated" });
    expect(existsSync(ran)).toBe(false);
  } finally {
    await app.evaluate(() =>
      ((globalThis as SecretsJourneyGlobal).secretsJourney as TakeHold).releaseTake?.(),
    );
  }
});
