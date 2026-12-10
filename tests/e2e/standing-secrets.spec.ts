import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  SAVED_DECISION_WORDS,
  SECRET_APPROVAL_CARD_WORDS,
  SECRETS_WORDS,
} from "../../src/shared/secrets";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { seedProject } from "./projectSeed";
import { launchSecrets, type SecretsJourneyGlobal, secretsArea } from "./secretsHarness";
import { settingsSection } from "./settings";
import { shownCard } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

// INFI-7: a marked credential recommends, but does not select, one project.
// Real cards, controller, protected owner and recipients use disposable custody
// and confirmation; no real account, keychain or credential is accessed.
// Completion: only an explicitly chosen project grant is saved, a new command
// in that project runs, and another project still asks.
test("standing approval follows one explicitly selected secret and project", async () => {
  const userDataDir = scratchDir("standing-secrets-journey-");
  const db = openDatabase(userDataDir);
  const now = Date.now();
  for (const [id, name, key] of [
    ["repo-website", "Website", "WEB"],
    ["repo-docs", "Docs", "DOC"],
  ] as const) {
    const path = join(userDataDir, id);
    execFileSync("git", ["init", "--initial-branch=main", path], { stdio: "pipe" });
    seedProject(db, { id, path, name, setupKind: "adopt", addedAt: now, key });
  }
  const tasks = new TaskService({ db, strict: true, now: () => now });
  const copies: Record<string, string> = {};
  for (const [id, repoId] of [
    ["deploy-one", "repo-website"],
    ["deploy-two", "repo-website"],
    ["docs-one", "repo-docs"],
  ] as const) {
    const folder = join(userDataDir, "worktrees", id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "deploy.sh"),
      'test -n "$DEPLOY_TOKEN" && echo "$*" >> "$PWD/ran"\n',
    );
    seedTask(tasks, { id, repoId, title: id, status: "completed", worktreeDir: folder });
    copies[id] = realpathSync(folder);
  }
  db.close();
  const { app, page, close } = await launchSecrets({ userDataDir });
  const entry = { ref: "website-deploy", label: "Website deployment", environment: "Staging" };
  const title = SECRET_APPROVAL_CARD_WORDS.titleProgram(
    [entry.label],
    basename(realpathSync("/bin/sh")),
  );
  const run = (task: string, id: string, args: string[]) =>
    app.evaluate(
      async (_electron, input) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets
          .commandFor({ task: input.task })
          .inject(input.use),
      {
        task,
        use: {
          id,
          reason: "Deploy the staging site",
          env: { DEPLOY_TOKEN: entry.ref },
          argv: ["/bin/sh", join(copies[task] ?? "", "deploy.sh"), ...args],
          cwd: copies[task] ?? "",
        },
      },
    );
  const state = (request: string) =>
    app.evaluate(async (_electron, request) => {
      const f = (globalThis as SecretsJourneyGlobal).secretsJourney;
      const view = await f.core.services.secrets.view();
      return {
        state:
          view.uses.find((use) => use.request === request)?.state ??
          view.history.find((item) => item.request === request)?.state,
        confirmations: f.confirmations,
      };
    }, request);
  try {
    await app.evaluate(async (_electron, entry) => {
      await (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets.put({
        ...entry,
        value: "invented-website-deploy-token",
        expectedVersion: 0,
        expectedRevision: null,
      });
    }, entry);
    await runFromSearch(app, page, "settings.secrets");
    const section = settingsSection(page, "secrets");
    await section
      .locator("details")
      .filter({ hasText: entry.label })
      .first()
      .locator(":scope > summary")
      .click();
    const toggle = section.getByRole("switch", { name: m.settingsSecretsSuggestStanding() });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await pressKey(toggle, "Enter");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    const first = await run("deploy-one", "standing-first", ["--staging"]);
    expect(first.state).toBe("waiting");
    const card = shownCard(page, title);
    const body = cardBody(card, title);
    const recommendation = body.locator("[data-standing-control] summary");
    await expect(recommendation).toContainText(m.secretsStandingRecommended());
    const disclosure = body.getByText(SECRET_APPROVAL_CARD_WORDS.keep(false), { exact: false });
    const disclosureBox = await disclosure.boundingBox();
    const initialFooterBox = await card.getByRole("textbox").boundingBox();
    expect(
      disclosureBox &&
        initialFooterBox &&
        disclosureBox.y + disclosureBox.height <= initialFooterBox.y,
    ).toBe(true);
    await pressKey(recommendation, "Enter");
    const select = body.locator('select[name="standing-choice"]');
    await expect(select).toBeVisible();
    await expect(select).toHaveValue("");
    const choiceBox = await select.boundingBox();
    const footerBox = await card.getByRole("textbox").boundingBox();
    expect(choiceBox && footerBox && choiceBox.y + choiceBox.height <= footerBox.y).toBe(true);
    await expect(
      select.locator("option").filter({ hasText: m.secretsStandingRecommended() }),
    ).toHaveCount(1);
    const projectChoice = JSON.stringify([first.request, entry.ref, "project"]);
    // Chromium's Mac native select menu does not accept Playwright's arrow key.
    if (process.platform === "linux") await pressKey(select, "ArrowDown");
    else await select.selectOption(projectChoice);
    await expect(select).toHaveValue(projectChoice);
    await runFromSearch(app, page, "focus.card-actions");
    await pressKey(
      card.getByRole("button", { name: m.secretsStandingSave(), exact: true }),
      "Enter",
    );
    await expect
      .poll(() => state(first.request))
      .toEqual({ state: "invalidated", confirmations: 1 });
    const second = await run("deploy-two", "standing-second", ["--check"]);
    await expect
      .poll(() => state(second.request))
      .toEqual({ state: "completed", confirmations: 1 });
    expect(readFileSync(join(copies["deploy-two"] ?? "", "ran"), "utf8")).toBe("--check\n");
    const other = await run("docs-one", "standing-other", ["--check"]);
    expect(other.state).toBe("waiting");
    await runFromSearch(app, page, "settings.secrets");
    await secretsArea(page, "decisions");
    const decisions = section.getByRole("region", { name: SECRETS_WORDS.decisionsRegion });
    await expect(decisions).toContainText(entry.label);
    const remove = decisions.getByRole("button", { name: SECRETS_WORDS.remove, exact: true });
    await pressKey(remove, "Enter");
    const confirm = decisions.getByRole("button", {
      name: SAVED_DECISION_WORDS.removeConfirm,
      exact: true,
    });
    await pressKey(confirm, "Enter");
    await expect(section).toContainText(SAVED_DECISION_WORDS.saved);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    const afterRemoval = await run("deploy-two", "standing-after-removal", ["--check"]);
    expect(afterRemoval.state).toBe("waiting");
  } finally {
    await close();
  }
});
