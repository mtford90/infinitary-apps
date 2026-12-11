import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { ProtectedSecrets } from "../../src/core/secrets/protected";
import { SecretRequests } from "../../src/core/secrets/requests";
import { saveStandingApproval } from "../../src/core/secrets/standingApproval";
import { openDatabase } from "../../src/core/storage/db";
import {
  markStandingSecretFormat,
  recordPersistedFormat,
} from "../../src/core/storage/savedDataCompatibility";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  SAVED_DECISION_WORDS,
  SECRET_APPROVAL_CARD_WORDS,
  SECRET_QUESTION_WORDS,
  SECRET_ROWS_WORDS,
  SECRETS_RECOVERY_WORDS,
  SECRETS_WORDS,
  secretRowField,
} from "../../src/shared/secrets";
import { disposableCustody } from "../helpers/disposableCustody";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { seedProject } from "./projectSeed";
import {
  launchSecrets,
  type SecretsJourney,
  type SecretsJourneyGlobal,
  secretsArea,
} from "./secretsHarness";
import { settingsSection } from "./settings";
import { clickInBody, shownCard } from "./stack";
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
  const websiteProject = db
    .prepare("SELECT project_id FROM repos WHERE id = ?")
    .get("repo-website") as { project_id: string };
  const apiDir = join(userDataDir, "repo-api");
  execFileSync("git", ["init", "--initial-branch=main", apiDir], { stdio: "pipe" });
  seedProject(db, {
    id: "repo-api",
    path: apiDir,
    name: "Website API",
    setupKind: "adopt",
    addedAt: now,
    project: websiteProject.project_id,
  });
  const tasks = new TaskService({ db, strict: true, now: () => now });
  const copies: Record<string, string> = {};
  for (const [id, repoId] of [
    ["deploy-one", "repo-website"],
    ["deploy-two", "repo-website"],
    ["api-one", "repo-api"],
    ["in-place", "repo-website"],
    ["docs-one", "repo-docs"],
    ["scratch-one", null],
  ] as const) {
    const folder =
      id === "in-place" ? join(userDataDir, "repo-website") : join(userDataDir, "worktrees", id);
    mkdirSync(folder, { recursive: true });
    // e2e-fixture: input -- the disposable deploy script is the project input the recipient runs.
    writeFileSync(
      join(folder, "deploy.sh"),
      'test -n "$DEPLOY_TOKEN" && echo "$*" >> "$PWD/ran"\n',
    );
    seedTask(tasks, {
      id,
      repoId,
      title: id,
      status: "completed",
      worktreeDir: folder,
      ...(id === "in-place" ? { shape: { kind: "implement", in_place: { folder: true } } } : {}),
    });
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
      async (_electron, input) => {
        return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
          return (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets
            .commandFor({ task: input.task })
            .inject(input.use);
        });
      },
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
      return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
        const f = (globalThis as SecretsJourneyGlobal).secretsJourney;
        const view = await f.core.services.secrets.view();
        return {
          state:
            view.uses.find((use) => use.request === request)?.state ??
            view.history.find((item) => item.request === request)?.state,
          confirmations: f.confirmations,
        };
      });
    }, request);
  try {
    await app.evaluate(async (_electron, entry) => {
      return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
        await (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets.put({
          ...entry,
          value: "invented-website-deploy-token",
          expectedVersion: 0,
          expectedRevision: null,
        });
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
    await app.evaluate(() => {
      (globalThis as SecretsJourneyGlobal).secretsJourney.confirmation = false;
    });
    await runFromSearch(app, page, "focus.card-actions");
    await pressKey(
      card.getByRole("button", { name: m.secretsStandingSave(), exact: true }),
      "Enter",
    );
    await expect.poll(() => state(first.request)).toEqual({ state: "waiting", confirmations: 1 });
    const refusedRules = await app.evaluate(async () => {
      return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
        return (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets
          .view()
          .then((view) => view.rules);
      });
    });
    expect(refusedRules).toEqual([]);
    await app.evaluate(() => {
      (globalThis as SecretsJourneyGlobal).secretsJourney.confirmation = true;
    });
    const redrawn = cardBody(shownCard(page, title), title);
    await pressKey(redrawn.locator("[data-standing-control] summary"), "Enter");
    const redrawnSelect = redrawn.locator('select[name="standing-choice"]');
    await expect(redrawnSelect).toHaveValue("");
    await redrawnSelect.selectOption(projectChoice);
    await runFromSearch(app, page, "focus.card-actions");
    await pressKey(
      card.getByRole("button", { name: m.secretsStandingSave(), exact: true }),
      "Enter",
    );
    await expect
      .poll(() => state(first.request))
      .toEqual({ state: "invalidated", confirmations: 2 });
    const second = await run("deploy-two", "standing-second", ["--check"]);
    await expect
      .poll(() => state(second.request))
      .toEqual({ state: "completed", confirmations: 2 });
    expect(readFileSync(join(copies["deploy-two"] ?? "", "ran"), "utf8")).toBe("--check\n");
    for (const task of ["api-one", "in-place"]) {
      const reuse = await run(task, `standing-${task}`, ["--verify"]);
      await expect
        .poll(() => state(reuse.request))
        .toEqual({ state: "completed", confirmations: 2 });
      expect(readFileSync(join(copies[task] ?? "", "ran"), "utf8")).toBe("--verify\n");
    }
    const scratch = await run("scratch-one", "standing-scratch", ["--check"]);
    expect(scratch.state).toBe("waiting");
    const scratchBody = cardBody(shownCard(page, title), title);
    const scratchSummary = scratchBody.locator("[data-standing-control] summary");
    await expect(scratchSummary).not.toContainText(m.secretsStandingRecommended());
    await pressKey(scratchSummary, "Enter");
    const scratchChoice = scratchBody.locator('select[name="standing-choice"]');
    await expect(scratchChoice).toHaveValue("");
    await scratchChoice.selectOption(JSON.stringify([scratch.request, entry.ref, "all-projects"]));
    await pressKey(
      shownCard(page, title).getByRole("button", { name: m.secretsStandingSave(), exact: true }),
      "Enter",
    );
    await expect
      .poll(() => state(scratch.request))
      .toEqual({ state: "invalidated", confirmations: 3 });
    const scratchAgain = await run("scratch-one", "standing-scratch-all", ["--verify"]);
    await expect
      .poll(() => state(scratchAgain.request))
      .toEqual({ state: "completed", confirmations: 3 });
    expect(readFileSync(join(copies["scratch-one"] ?? "", "ran"), "utf8")).toBe("--verify\n");
    await runFromSearch(app, page, "settings.secrets");
    await secretsArea(page, "decisions");
    const allDecision = section
      .getByRole("region", { name: SECRETS_WORDS.decisionsRegion })
      .locator("li")
      .filter({ hasText: m.secretsStandingAll() });
    await pressKey(
      allDecision.getByRole("button", { name: SECRETS_WORDS.remove, exact: true }),
      "Enter",
    );
    await pressKey(
      allDecision.getByRole("button", { name: SAVED_DECISION_WORDS.removeConfirm, exact: true }),
      "Enter",
    );
    await expect(section).toContainText(SAVED_DECISION_WORDS.saved);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    const other = await run("docs-one", "standing-other", ["--check"]);
    expect(other.state).toBe("waiting");
    await runFromSearch(app, page, "settings.secrets");
    const secretRow = section.locator("details").filter({ hasText: entry.label }).first();
    if ((await secretRow.getAttribute("open")) === null)
      await secretRow.locator(":scope > summary").click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await pressKey(toggle, "Enter");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    const afterSuggestionOff = await run("deploy-two", "standing-hint-off", ["--verify"]);
    await expect
      .poll(() => state(afterSuggestionOff.request))
      .toEqual({ state: "completed", confirmations: 4 });
    expect(readFileSync(join(copies["deploy-two"] ?? "", "ran"), "utf8")).toBe(
      "--check\n--verify\n",
    );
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

// INFI-7: a standing selection is independent of the grouped execution checkboxes.
test("standing choice saves through the shared footer with no execution rows selected", async () => {
  const userDataDir = scratchDir("standing-shared-journey-");
  const db = openDatabase(userDataDir);
  const now = Date.now();
  const projectDir = join(userDataDir, "website");
  execFileSync("git", ["init", "--initial-branch=main", projectDir], { stdio: "pipe" });
  seedProject(db, {
    id: "repo-website",
    path: projectDir,
    name: "Website",
    setupKind: "adopt",
    addedAt: now,
    key: "WEB",
  });
  const tasks = new TaskService({ db, strict: true, now: () => now });
  const cwd = realpathSync(projectDir);
  for (const id of ["deploy-one", "deploy-two"])
    seedTask(tasks, {
      id,
      repoId: "repo-website",
      title: "Deploy",
      status: "completed",
      worktreeDir: cwd,
    });
  db.close();
  const { app, page, close } = await launchSecrets({ userDataDir });
  try {
    const requests = await app.evaluate(async (_electron, cwd) => {
      return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
        const services = (globalThis as SecretsJourneyGlobal).secretsJourney.core.services;
        await services.secrets.put({
          ref: "website-deploy",
          label: "Website deployment",
          environment: "Staging",
          value: "invented-website-deploy-token",
          expectedVersion: 0,
          expectedRevision: null,
        });
        const result: string[] = [];
        for (const [index, task] of ["deploy-one", "deploy-two"].entries()) {
          const receipt = await services.secrets.commandFor({ task }).inject({
            id: `shared-${index}`,
            reason: "Deploy staging",
            env: { DEPLOY_TOKEN: "website-deploy" },
            argv: ["/usr/bin/true"],
            cwd,
          });
          result.push(receipt.request);
        }
        return result;
      });
    }, cwd);
    const title = SECRET_ROWS_WORDS.title(2);
    const card = shownCard(page, title);
    const body = cardBody(card, title);
    for (const request of requests) {
      const checkbox = body.locator(`input[name="${secretRowField(request)}"]`);
      await expect(checkbox).toBeChecked();
      await clickInBody(checkbox);
      await expect(checkbox).not.toBeChecked();
    }
    await clickInBody(body.locator("[data-standing-control] summary"));
    const select = body.locator('select[name="standing-choice"]');
    await expect(select).toHaveValue("");
    const projectOptions = select.locator("option").filter({ hasText: "(WEB)" });
    await expect(projectOptions).toHaveCount(2);
    await expect(projectOptions.nth(0)).toContainText("1.");
    await expect(projectOptions.nth(1)).toContainText("2.");
    await select.selectOption(JSON.stringify([requests[0], "website-deploy", "project"]));
    await card.getByRole("button", { name: m.secretsStandingSave(), exact: true }).click();
    await expect
      .poll(async () =>
        app.evaluate(async (_electron, ids) => {
          return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
            const view = await (
              globalThis as SecretsJourneyGlobal
            ).secretsJourney.core.services.secrets.view();
            return ids.map(
              (id) =>
                view.uses.find((one) => one.request === id)?.state ??
                view.history.find((one) => one.request === id)?.state,
            );
          });
        }, requests),
      )
      .toEqual(["invalidated", "waiting"]);
  } finally {
    await close();
  }
});

// INFI-7: a name suggesting a test credential does not authorize a recommendation.
test("an unmarked name, replacement, restore, mixed secrets and Forget preserve consent", async () => {
  const userDataDir = scratchDir("standing-unmarked-journey-");
  const db = openDatabase(userDataDir);
  const cwd = join(userDataDir, "website");
  execFileSync("git", ["init", "--initial-branch=main", cwd], { stdio: "pipe" });
  seedProject(db, { id: "website", path: cwd, name: "Website", setupKind: "adopt", key: "WEB" });
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: "test-deploy",
    repoId: "website",
    title: "Test deployment",
    status: "completed",
    worktreeDir: cwd,
  });
  db.close();
  const { app, page, close } = await launchSecrets({ userDataDir });
  try {
    const receipt = await app.evaluate(async (_electron, cwd) => {
      return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
        const secrets = (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets;
        await secrets.put({
          ref: "test-token",
          label: "Test token",
          environment: "Test",
          value: "invented-test-token",
          expectedVersion: 0,
          expectedRevision: null,
        });
        return secrets.commandFor({ task: "test-deploy" }).inject({
          id: "unmarked-test",
          reason: "Test the deployment",
          env: { TOKEN: "test-token" },
          argv: ["/usr/bin/true"],
          cwd,
        });
      });
    }, cwd);
    expect(receipt.state).toBe("waiting");
    const title = SECRET_APPROVAL_CARD_WORDS.titleProgram(
      ["Test token"],
      basename(realpathSync("/usr/bin/true")),
    );
    const body = cardBody(shownCard(page, title), title);
    await expect(body.locator("[data-standing-control] summary")).not.toContainText(
      m.secretsStandingRecommended(),
    );
    await pressKey(body.locator("[data-standing-control] summary"), "Enter");
    await expect(body.locator('select[name="standing-choice"]')).toHaveValue("");
    await runFromSearch(app, page, "settings.secrets");
    const section = settingsSection(page, "secrets");
    const row = section.getByRole("listitem").filter({ hasText: "Test token" });
    await pressKey(row.locator("summary"), "Enter");
    const toggle = row.getByRole("switch", { name: m.settingsSecretsSuggestStanding() });
    await pressKey(toggle, "Enter");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    const marked = cardBody(shownCard(page, title), title);
    await pressKey(marked.locator("[data-standing-control] summary"), "Enter");
    await marked
      .locator('select[name="standing-choice"]')
      .selectOption(JSON.stringify([receipt.request, "test-token", "project"]));
    await pressKey(
      shownCard(page, title).getByRole("button", { name: m.secretsStandingSave(), exact: true }),
      "Enter",
    );
    await expect
      .poll(async () =>
        app.evaluate(async () => {
          return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
            return (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets
              .view()
              .then((view) => view.rules.length);
          });
        }),
      )
      .toBe(1);
    await expect
      .poll(async () =>
        app.evaluate(async (_electron, request) => {
          return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
            const view = await (
              globalThis as SecretsJourneyGlobal
            ).secretsJourney.core.services.secrets.view();
            return view.history.find((entry) => entry.request === request)?.state;
          });
        }, receipt.request),
      )
      .toBe("invalidated");
    await runFromSearch(app, page, "settings.secrets");
    await pressKey(row.locator("summary"), "Enter");
    await pressKey(row.getByRole("button", { name: SECRETS_WORDS.replace, exact: true }), "Enter");
    await section
      .getByLabel(SECRETS_WORDS.value, { exact: true })
      .fill("invented-replacement-test-token");
    await pressKey(section.getByRole("button", { name: SECRETS_WORDS.save, exact: true }), "Enter");
    await expect(section.getByRole("status")).toHaveText(SECRETS_WORDS.saved);
    if ((await row.locator("details").getAttribute("open")) === null)
      await pressKey(row.locator("summary"), "Enter");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    const afterReplace = await app.evaluate(async (_electron, cwd) => {
      return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
        const secrets = (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets;
        const view = await secrets.view();
        const next = await secrets.commandFor({ task: "test-deploy" }).inject({
          id: "replaced-test",
          reason: "Test the replacement",
          env: { TOKEN: "test-token" },
          argv: ["/usr/bin/true"],
          cwd,
        });
        return { rules: view.rules.length, state: next.state, request: next.request };
      });
    }, cwd);
    expect(afterReplace).toMatchObject({ rules: 0, state: "waiting" });
    await page.getByRole("button", { name: "Back", exact: true }).click();
    const freshCard = shownCard(page, title);
    const freshBody = cardBody(freshCard, title);
    await pressKey(freshBody.locator("[data-standing-control] summary"), "Enter");
    await freshBody
      .locator('select[name="standing-choice"]')
      .selectOption(JSON.stringify([afterReplace.request, "test-token", "project"]));
    await pressKey(
      freshCard.getByRole("button", { name: m.secretsStandingSave(), exact: true }),
      "Enter",
    );
    await expect
      .poll(async () =>
        app.evaluate(async () => {
          return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
            return (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets
              .view()
              .then((view) => view.rules.length);
          });
        }),
      )
      .toBe(1);
    await runFromSearch(app, page, "settings.secrets");
    await secretsArea(page, "copy");
    const recovery = section.getByRole("region", {
      name: SECRETS_RECOVERY_WORDS.region,
      exact: true,
    });
    await pressKey(
      recovery.getByRole("button", { name: SECRETS_RECOVERY_WORDS.saveButton, exact: true }),
      "Enter",
    );
    await expect(section.getByRole("status")).toHaveText(SECRETS_RECOVERY_WORDS.save.saved);
    await pressKey(
      recovery.getByRole("button", { name: SECRETS_RECOVERY_WORDS.restoreButton, exact: true }),
      "Enter",
    );
    await expect(section.getByRole("status")).toHaveText(SECRETS_RECOVERY_WORDS.restore.restored);
    const restored = await app.evaluate(async (_electron, cwd) => {
      return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
        const secrets = (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets;
        const view = await secrets.view();
        const next = await secrets.commandFor({ task: "test-deploy" }).inject({
          id: "restored-test",
          reason: "Test after restore",
          env: { TOKEN: "test-token" },
          argv: ["/usr/bin/true"],
          cwd,
        });
        return { rules: view.rules.length, state: next.state, request: next.request };
      });
    }, cwd);
    expect(restored).toMatchObject({ rules: 0, state: "waiting" });
    await page.getByRole("button", { name: "Back", exact: true }).click();
    const restoredCard = shownCard(page, title);
    const restoredBody = cardBody(restoredCard, title);
    await pressKey(restoredBody.locator("[data-standing-control] summary"), "Enter");
    await restoredBody
      .locator('select[name="standing-choice"]')
      .selectOption(JSON.stringify([restored.request, "test-token", "project"]));
    await pressKey(
      restoredCard.getByRole("button", { name: m.secretsStandingSave(), exact: true }),
      "Enter",
    );
    await expect
      .poll(async () =>
        app.evaluate(async () => {
          return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
            return (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets
              .view()
              .then((view) => view.rules.length);
          });
        }),
      )
      .toBe(1);
    const mixed = await app.evaluate(async (_electron, cwd) => {
      return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
        const secrets = (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets;
        await secrets.put({
          ref: "other-token",
          label: "Other token",
          environment: "Test",
          value: "invented-other-token",
          expectedVersion: 0,
          expectedRevision: null,
        });
        return secrets.commandFor({ task: "test-deploy" }).inject({
          id: "mixed-test",
          reason: "Test independently covered credentials",
          env: { FIRST: "test-token", SECOND: "other-token" },
          argv: ["/bin/sh", "-c", "echo ran > mixed-ran"],
          cwd,
        });
      });
    }, cwd);
    expect(mixed.state).toBe("waiting");
    expect(() => readFileSync(join(cwd, "mixed-ran"), "utf8")).toThrow();
    await runFromSearch(app, page, "settings.secrets");
    if ((await row.locator("details").getAttribute("open")) === null)
      await pressKey(row.locator("summary"), "Enter");
    await pressKey(row.getByRole("button", { name: SECRETS_WORDS.forget, exact: true }), "Enter");
    await pressKey(
      row.getByRole("button", { name: SECRET_QUESTION_WORDS.forget, exact: true }),
      "Enter",
    );
    await expect(section.getByRole("status")).toHaveText(SECRET_QUESTION_WORDS.forgotten);
    const afterForget = await app.evaluate(async (_electron, cwd) => {
      return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
        const secrets = (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets;
        await secrets.put({
          ref: "test-token",
          label: "Test token",
          environment: "Test",
          value: "invented-readded-test-token",
          expectedVersion: 0,
          expectedRevision: null,
        });
        const view = await secrets.view();
        const next = await secrets.commandFor({ task: "test-deploy" }).inject({
          id: "forgotten-test",
          reason: "Test after forgetting",
          env: { TOKEN: "test-token" },
          argv: ["/usr/bin/true"],
          cwd,
        });
        return { rules: view.rules.length, state: next.state };
      });
    }, cwd);
    expect(afterForget).toEqual({ rules: 0, state: "waiting" });
  } finally {
    await close();
  }
});

// INFI-7: starting over does not carry standing authority from the lost profile.
test("starting over with orphaned custody leaves no standing authority", async () => {
  const custody = disposableCustody();
  const cwd = realpathSync(scratchDir("standing-first-life-"));
  recordPersistedFormat(cwd);
  const backend = await ProtectedSecrets.open({
    dir: join(cwd, "secrets"),
    custody,
    initialize: true,
    environment: () => ({}),
    authentication: { available: async () => true, confirm: async () => true },
    beforeStandingRules: () => markStandingSecretFormat(cwd),
    projectForUse: () => ({ id: "project-website", name: "Website", key: "WEB" }),
  });
  await backend.putSecret(
    "website-deploy",
    "Website deployment",
    Buffer.from("invented-start-over-token"),
    { discoverable: true },
  );
  const requests = new SecretRequests(backend);
  const first = await requests.inject(
    {
      id: "first-life",
      reason: "Deploy staging",
      env: { TOKEN: "website-deploy" },
      argv: ["/usr/bin/true"],
      cwd,
    },
    { task: "deploy-task" },
  );
  expect(
    await saveStandingApproval({
      owner: { protected: backend, requests },
      request: first.request,
      ref: "website-deploy",
      scope: "project",
      now: Date.now,
      reason: "Approve for the project",
    }),
  ).toBe("saved");
  expect(backend.authority()?.rules).toHaveLength(1);
  const launched = await launchSecrets({ leftCustody: custody.slots });
  const { app, page } = launched;
  const section = settingsSection(page, "secrets");
  try {
    await runFromSearch(app, page, "settings.secrets");
    await expect(section.getByText(SECRETS_RECOVERY_WORDS.needed(), { exact: true })).toBeVisible();
    await pressKey(
      section.getByRole("button", { name: SECRETS_RECOVERY_WORDS.startOverButton, exact: true }),
      "Enter",
    );
    await expect(section.getByRole("status")).toHaveText(SECRETS_RECOVERY_WORDS.startOver.started);
    const view = await app.evaluate(async () => {
      return (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async () => {
        return (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets.view();
      });
    });
    expect(view).toMatchObject({ availability: "available", entries: [], rules: [], devices: [] });
  } finally {
    await launched.close();
  }
});

// INFI-7: standing authority survives restart but not removal of its project.
test("a standing grant survives restart but not project removal", async () => {
  const userDataDir = scratchDir("standing-restart-journey-");
  const db = openDatabase(userDataDir);
  const cwd = join(userDataDir, "website");
  execFileSync("git", ["init", "--initial-branch=main", cwd], { stdio: "pipe" });
  seedProject(db, { id: "website", path: cwd, name: "Website", setupKind: "adopt", key: "WEB" });
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: "deploy",
    repoId: "website",
    title: "Deploy",
    status: "completed",
    worktreeDir: cwd,
  });
  db.close();
  let launched = await launchSecrets({ userDataDir });
  try {
    const first = await launched.app.evaluate(
      (_electron, cwd) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
          await services.secrets.put({
            ref: "restart-token",
            label: "Restart token",
            environment: "Staging",
            value: "invented-restart-token",
            expectedVersion: 0,
            expectedRevision: null,
          });
          return services.secrets.commandFor({ task: "deploy" }).inject({
            id: "before-restart",
            reason: "Check staging",
            env: { TOKEN: "restart-token" },
            argv: ["/usr/bin/true"],
            cwd,
          });
        }),
      cwd,
    );
    expect(first.state).toBe("waiting");
    const title = SECRET_APPROVAL_CARD_WORDS.titleProgram(
      ["Restart token"],
      basename(realpathSync("/usr/bin/true")),
    );
    const card = shownCard(launched.page, title);
    const body = cardBody(card, title);
    await pressKey(body.locator("[data-standing-control] summary"), "Enter");
    await body
      .locator('select[name="standing-choice"]')
      .selectOption(JSON.stringify([first.request, "restart-token", "project"]));
    await pressKey(
      card.getByRole("button", { name: m.secretsStandingSave(), exact: true }),
      "Enter",
    );
    await expect
      .poll(() =>
        launched.app.evaluate(() =>
          (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(
            async ({ services }) => (await services.secrets.view()).rules.length,
          ),
        ),
      )
      .toBe(1);
    const slots = await launched.app.evaluate(() =>
      [...(globalThis as SecretsJourneyGlobal).secretsJourney.custody.slots].map(
        ([key, value]) => [key, value.toString("base64")] as const,
      ),
    );
    await launched.close();
    launched = await launchSecrets({
      userDataDir,
      leftCustody: new Map(slots.map(([key, value]) => [key, Buffer.from(value, "base64")])),
    });
    const result = await launched.app.evaluate(
      (_electron, cwd) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
          const view = await services.secrets.view();
          const receipt = await services.secrets.commandFor({ task: "deploy" }).inject({
            id: "after-restart",
            reason: "Check staging after restart",
            env: { TOKEN: "restart-token" },
            argv: ["/bin/sh", "-c", 'test -n "$TOKEN" && echo ran > restart-ran'],
            cwd,
          });
          return { rules: view.rules.length, request: receipt.request };
        }),
      cwd,
    );
    expect(result.rules).toBe(1);
    await expect
      .poll(() =>
        launched.app.evaluate(
          (_electron, request) =>
            (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
              const view = await services.secrets.view();
              return (
                view.uses.find((use) => use.request === request)?.state ??
                view.history.find((entry) => entry.request === request)?.state
              );
            }),
          result.request,
        ),
      )
      .toBe("completed");
    expect(readFileSync(join(cwd, "restart-ran"), "utf8")).toBe("ran\n");
    expect(
      await launched.app.evaluate(
        () => (globalThis as SecretsJourneyGlobal).secretsJourney.confirmations,
      ),
    ).toBe(0);
    const removed = await launched.app.evaluate(
      (_electron, cwd) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
          services.repos.unregister("website");
          return services.secrets.commandFor({ task: "deploy" }).inject({
            id: "after-project-removal",
            reason: "Check staging after project removal",
            env: { TOKEN: "restart-token" },
            argv: ["/bin/sh", "-c", "echo wrong >> restart-ran"],
            cwd,
          });
        }),
      cwd,
    );
    expect(removed.state).toBe("waiting");
    expect(readFileSync(join(cwd, "restart-ran"), "utf8")).toBe("ran\n");
  } finally {
    await launched.close();
  }
});

// INFI-7: existing Ask and Never override standing access, and hidden entries cannot be requested.
test("existing Ask and Never decisions override standing grants and hidden credentials stay unavailable", async () => {
  const userDataDir = scratchDir("standing-precedence-journey-");
  const db = openDatabase(userDataDir);
  const cwd = join(userDataDir, "website");
  execFileSync("git", ["init", "--initial-branch=main", cwd], { stdio: "pipe" });
  seedProject(db, { id: "website", path: cwd, name: "Website", setupKind: "adopt", key: "WEB" });
  const project = (
    db.prepare("SELECT project_id FROM repos WHERE id = ?").get("website") as { project_id: string }
  ).project_id;
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: "deploy",
    repoId: "website",
    title: "Deploy",
    status: "completed",
    worktreeDir: cwd,
  });
  db.close();
  recordPersistedFormat(userDataDir);
  const custody = disposableCustody();
  const backend = await ProtectedSecrets.open({
    dir: join(userDataDir, "secrets"),
    custody,
    initialize: true,
    environment: () => ({}),
    authentication: { available: async () => true, confirm: async () => true },
    beforeStandingRules: () => markStandingSecretFormat(userDataDir),
    projectForUse: () => ({ id: project, name: "Website", key: "WEB" }),
  });
  for (const ref of ["ask-token", "never-token"])
    await backend.putSecret(ref, ref, Buffer.from(`invented-${ref}`), { discoverable: true });
  await backend.putSecret("hidden-token", "Hidden token", Buffer.from("invented-hidden-token"), {
    discoverable: false,
  });
  const requests = new SecretRequests(backend);
  for (const ref of ["ask-token", "never-token"]) {
    const first = await requests.inject(
      {
        id: `grant-${ref}`,
        reason: "Check staging",
        env: { TOKEN: ref },
        argv: ["/usr/bin/true"],
        cwd,
      },
      { task: "deploy" },
    );
    expect(
      await saveStandingApproval({
        owner: { protected: backend, requests },
        request: first.request,
        ref,
        scope: "project",
        now: Date.now,
        reason: "Approve project credential",
      }),
    ).toBe("saved");
  }
  const authority = backend.authority();
  if (!authority) throw new Error("No saved authority.");
  const proposal = backend.proposeAuthority(
    {
      rules: [
        ...authority.rules,
        { id: "earlier-ask", effect: "ask", secret: "ask-token" },
        { id: "earlier-never", effect: "never", secret: "never-token" },
      ],
      devices: authority.devices,
    },
    authority,
  );
  if (!proposal) throw new Error("No prior-decision proposal.");
  const proof = await backend.confirmAuthority(
    proposal.digest,
    Date.now() + 300_000,
    "Keep prior decisions",
  );
  if (!proof) throw new Error("Prior decisions were not confirmed.");
  expect(await backend.saveAuthority(proposal.authority, proof)).toBe("stored");
  const launched = await launchSecrets({ userDataDir, leftCustody: custody.slots });
  try {
    const result = await launched.app.evaluate(
      (_electron, cwd) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
          const run = (ref: string) =>
            services.secrets.commandFor({ task: "deploy" }).inject({
              id: `use-${ref}`,
              reason: "Check staging",
              env: { TOKEN: ref },
              argv: ["/usr/bin/true"],
              cwd,
            });
          return {
            ask: (await run("ask-token")).state,
            never: (await run("never-token")).state,
            hidden: (await run("hidden-token")).state,
          };
        }),
      cwd,
    );
    expect(result).toEqual({ ask: "waiting", never: "denied", hidden: "unavailable" });
    const invalid = await launched.app.evaluate(() =>
      (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
        const owner = await services.secrets.ready();
        const current = owner?.protected.authority();
        if (!owner || !current) throw new Error("No live authority.");
        const proposal = owner.protected.proposeAuthority(
          {
            rules: [
              ...current.rules,
              { id: "missing-scope", effect: "allow", secret: "ask-token" },
            ],
            devices: current.devices,
          },
          current,
        );
        if (!proposal) throw new Error("No authority proposal.");
        const proof = await owner.protected.confirmAuthority(
          proposal.digest,
          Date.now() + 300_000,
          "Check legacy validation",
        );
        if (!proof) throw new Error("No confirmation.");
        const result = await owner.protected.saveAuthority(proposal.authority, proof);
        return {
          result,
          unchanged:
            JSON.stringify(owner.protected.authority()?.rules) === JSON.stringify(current.rules),
        };
      }),
    );
    expect(invalid).toEqual({ result: "invalid", unchanged: true });
  } finally {
    await launched.close();
  }
});

// INFI-7: a request withdrawn during confirmation cannot leave standing authority.
test("withdrawing a request during standing confirmation saves no grant", async () => {
  const userDataDir = scratchDir("standing-stale-confirmation-");
  const db = openDatabase(userDataDir);
  const cwd = join(userDataDir, "website");
  execFileSync("git", ["init", "--initial-branch=main", cwd], { stdio: "pipe" });
  seedProject(db, { id: "website", path: cwd, name: "Website", setupKind: "adopt", key: "WEB" });
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: "deploy",
    repoId: "website",
    title: "Deploy",
    status: "completed",
    worktreeDir: cwd,
  });
  db.close();
  const launched = await launchSecrets({ userDataDir });
  const { app, page } = launched;
  try {
    const first = await app.evaluate(
      (_electron, cwd) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
          await services.secrets.put({
            ref: "stale-token",
            label: "Stale token",
            environment: "Staging",
            value: "invented-stale-token",
            expectedVersion: 0,
            expectedRevision: null,
          });
          return services.secrets.commandFor({ task: "deploy" }).inject({
            id: "stale-request",
            reason: "Check staging",
            env: { TOKEN: "stale-token" },
            argv: ["/usr/bin/true"],
            cwd,
          });
        }),
      cwd,
    );
    const title = SECRET_APPROVAL_CARD_WORDS.titleProgram(
      ["Stale token"],
      basename(realpathSync("/usr/bin/true")),
    );
    const card = shownCard(page, title);
    const body = cardBody(card, title);
    await pressKey(body.locator("[data-standing-control] summary"), "Enter");
    await body
      .locator('select[name="standing-choice"]')
      .selectOption(JSON.stringify([first.request, "stale-token", "project"]));
    await app.evaluate(() =>
      (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => {
        const fixture = (globalThis as SecretsJourneyGlobal).secretsJourney as SecretsJourney & {
          heldConfirmation?: boolean;
          settledNotice?: unknown;
          releaseConfirmation?: () => void;
        };
        const settings = services.secrets as unknown as {
          settleCard: (...args: unknown[]) => Promise<void>;
        };
        const settle = settings.settleCard.bind(settings);
        settings.settleCard = async (...args) => {
          await settle(...args);
          fixture.settledNotice = args[3];
        };
        const owner = await services.secrets.ready();
        if (!owner) throw new Error("No protected owner.");
        const confirm = owner.protected.confirmAuthority.bind(owner.protected);
        owner.protected.confirmAuthority = async (...args) => {
          fixture.heldConfirmation = true;
          await new Promise<void>((resolve) => {
            fixture.releaseConfirmation = resolve;
          });
          return confirm(...args);
        };
      }),
    );
    await pressKey(
      card.getByRole("button", { name: m.secretsStandingSave(), exact: true }),
      "Enter",
    );
    await expect
      .poll(() =>
        app.evaluate(
          () =>
            (
              (globalThis as SecretsJourneyGlobal).secretsJourney as SecretsJourney & {
                heldConfirmation?: boolean;
              }
            ).heldConfirmation,
        ),
      )
      .toBe(true);
    const cancelled = await app.evaluate(
      (_electron, request) =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(({ services }) =>
          services.secrets.commandFor({ task: "deploy" }).cancel(request),
        ),
      first.request,
    );
    expect(cancelled?.state).toBe("cancelled");
    await app.evaluate(() =>
      (
        (globalThis as SecretsJourneyGlobal).secretsJourney as SecretsJourney & {
          releaseConfirmation?: () => void;
        }
      ).releaseConfirmation?.(),
    );
    await expect
      .poll(() =>
        app.evaluate(() =>
          (globalThis as SecretsJourneyGlobal).secretsJourney.onTurn(async ({ services }) => ({
            notice: (
              (globalThis as SecretsJourneyGlobal).secretsJourney as SecretsJourney & {
                settledNotice?: unknown;
              }
            ).settledNotice,
            rules: (await services.secrets.view()).rules.length,
          })),
        ),
      )
      .toEqual({ notice: SECRET_APPROVAL_CARD_WORDS.changed, rules: 0 });
  } finally {
    await app.evaluate(() =>
      (
        (globalThis as SecretsJourneyGlobal).secretsJourney as SecretsJourney & {
          releaseConfirmation?: () => void;
        }
      ).releaseConfirmation?.(),
    );
    await launched.close();
  }
});
