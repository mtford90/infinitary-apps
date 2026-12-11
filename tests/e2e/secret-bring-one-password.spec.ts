import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { decode } from "@toon-format/toon";
import { hostEnv } from "../../src/core/hostEnv";
import { SECRETS_COMMAND } from "../../src/core/secrets/requests";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { ONE_PASSWORD } from "../../src/shared/onePasswordBring";
import { SECRET_BRING_CARD_WORDS } from "../../src/shared/secretBring";
import {
  DATABASE_FIELD,
  DEPLOY_FIELD,
  ONE_PASSWORD_FIELDS,
  onePasswordCli,
  WEBHOOK_FIELD,
} from "../helpers/onePasswordCli";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { savedText } from "./savedText";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { shownCard } from "./stack";
import { focusOn, pressKey } from "./windowKeys";

// Issue #983: select exact vault fields and read them once after one approval.
// The real CLI path, card, inbox, journal and sealed store run with a stand-in
// 1Password CLI and disposable custody. This needs Electron and /bin/sh, no
// account or network, and uses only its own scratch folders.
test("one 1Password approval reads and keeps exactly the ticked fields", async () => {
  const task = { id: "one-password-bring", title: "Move the staging keys" };
  const cli = onePasswordCli();
  const userDataDir = scratchDir("infinitary-one-password-journey-");
  const db = openDatabase(userDataDir);
  try {
    seedTask(new TaskService({ db, strict: true }), { ...task, status: "idle" });
  } finally {
    db.close();
  }
  const launched = await launchSecrets({ userDataDir, env: { PATH: cli.path } });
  const { app, page } = launched;
  try {
    const shell = await app.evaluate((_electron, taskId) => {
      const { onTurn } = (globalThis as SecretsJourneyGlobal).secretsJourney;
      return onTurn(({ services }) => {
        if (!services.taskCommands) throw new Error("The test needs a task channel.");
        return services.taskCommands.grant("one-password-bring-proof", {
          secrets: {
            ...services.secrets.commandFor({ task: taskId }),
            ...services.secretBrings.commandFor(taskId),
          },
        });
      });
    }, task.id);
    const bin = shell.path[0];
    if (!bin) throw new Error("The task channel supplied no command folder.");
    const run = (...args: string[]) =>
      promisify(execFile)(join(bin, SECRETS_COMMAND), args, {
        env: { ...hostEnv(), ...shell.env },
        encoding: "utf8",
      });
    const asked = await run(
      "bring-1password",
      "--fields",
      JSON.stringify(ONE_PASSWORD_FIELDS),
      "--id",
      "staging-keys",
      "--reason",
      "Bring keys for the staging deploy",
    );
    expect(decode(asked.stdout)).toMatchObject({ bring: { state: "waiting" } });
    const title = SECRET_BRING_CARD_WORDS.title(ONE_PASSWORD_FIELDS.length, ONE_PASSWORD);
    const card = shownCard(page, title);
    await expect(card).toBeVisible();
    const body = cardBody(page, title);
    await expect(body.locator("[data-secret-bring-reference]")).toHaveText(
      ONE_PASSWORD_FIELDS.map((field) => field.reference),
    );
    const pick = (name: string) => card.getByRole("checkbox", { name });
    const deploy = pick(DEPLOY_FIELD.name);
    const database = pick(DATABASE_FIELD.name);
    for (const field of [deploy, database, pick(WEBHOOK_FIELD.name)]) {
      await expect(field).not.toBeChecked();
    }
    expect(cli.reads()).toEqual([]);
    await focusOn(deploy);
    await pressKey(deploy, "Space");
    await pressKey(deploy, "ArrowDown");
    await expect(database).toBeFocused();
    await pressKey(database, "Space");
    await pressKey(database, "Enter");
    await expect(card).toHaveCount(0);
    expect(cli.reads()).toEqual([DEPLOY_FIELD.reference, DATABASE_FIELD.reference]);
    const result = await run("status", "staging-keys");
    expect(decode(result.stdout)).toMatchObject({
      bring: {
        state: "kept",
        secrets: [
          { name: DEPLOY_FIELD.name, outcome: "kept" },
          { name: DATABASE_FIELD.name, outcome: "kept" },
          { name: WEBHOOK_FIELD.name, outcome: "skipped" },
        ],
      },
    });
    const saved = savedText(userDataDir);
    expect(
      saved.filter(({ file }) => file.startsWith(join(userDataDir, "secrets", "values"))),
    ).toHaveLength(2);
    for (const { file, text } of [
      ...saved,
      { file: SECRETS_COMMAND, text: asked.stdout + result.stdout },
    ]) {
      for (const value of [DEPLOY_FIELD.value, DATABASE_FIELD.value, WEBHOOK_FIELD.value]) {
        expect(text, file).not.toContain(value.trimEnd());
        expect(text, file).not.toContain(Buffer.from(value).toString("base64"));
      }
    }
  } finally {
    await launched.close();
  }
});
