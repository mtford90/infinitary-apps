import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SecretUsesThere } from "../helper/secretUses";
import { ProtectedSecrets } from "./protected";
import { SecretsSettings } from "./settings";

// INFI-7: removal before remote delivery stops a standing grant, while the
// authenticated work route and its recipient keep the one-time handoff.
it("does not deliver a standing secret after its decision is removed", async () => {
  const cards: Omit<Card, "author" | "priority" | "status" | "createdAt">[] = [];
  const computer = { id: "work-mac", label: "Build Mac" };
  const task = "deploy-task";
  const dir = scratchDir("standing-remote-owner-");
  const custody = disposableCustody();
  const settings = new SecretsSettings({
    open: (initialize) =>
      ProtectedSecrets.open({
        dir,
        custody,
        initialize,
        environment: () => ({ PATH: "/usr/bin:/bin" }),
        beforeStandingRules: () => {},
        authentication: { available: async () => true, confirm: async () => true },
        projectForUse: (id, device) =>
          id === task && device === computer.id ? { id: "website", name: "Website" } : undefined,
      }),
    raise: (card) => {
      cards.push(card);
    },
    withdraw: () => {},
    changed: () => {},
    taskOpen: () => true,
    taskTitle: () => "Deploy the site",
  });
  await settings.put({
    ref: "deploy-key",
    label: "Deploy key",
    value: "invented-deploy-token",
    environment: "Staging",
    expectedVersion: 0,
    expectedRevision: null,
  });
  const cwd = await realpath(scratchDir("standing-remote-recipient-"));
  const script = join(cwd, "deploy.sh");
  const marker = join(cwd, "ran");
  await writeFile(script, 'test -n "$DEPLOY_TOKEN" && echo ran >> "$PWD/ran"\n');
  let removeBeforeTake = false;
  let calls = 0;
  const context = { task, computer };
  const there = new SecretUsesThere({
    home: {
      list: async () => [],
      use: (input) => settings.elsewhere(context, structuredClone(input)),
      take: async (request) => {
        if (removeBeforeTake) {
          removeBeforeTake = false;
          const question = (await settings.action({ kind: "save-rules", rules: [] })).question;
          if (!question) throw new Error("No removal question");
          await settings.action({ kind: "answer", pass: question.confirm.pass });
        }
        calls += 1;
        return settings.take(context, request, `take-${calls}`);
      },
    },
    runsDir: scratchDir("standing-remote-runs-"),
    environment: () => ({ PATH: "/usr/bin:/bin" }),
  });
  const run = (id: string) =>
    there.inject({
      id,
      reason: "Deploy the staging site",
      cwd,
      argv: ["/bin/sh", script],
      env: { DEPLOY_TOKEN: "deploy-key" },
    });
  const first = await run("first-deployment");
  expect(first.state).toBe("waiting");
  const offer = cards
    .at(-1)
    ?.actions.find((action) => action.label === m.secretsStandingSave())?.effect;
  if (offer?.kind !== "host" || !offer.arg) throw new Error("No standing approval offer");
  await settings.decide(offer.arg, "card", undefined, [
    { name: "standing-choice", values: [JSON.stringify([first.request, "deploy-key", "project"])] },
  ]);
  expect((await settings.view()).rules).toHaveLength(1);
  const allowed = await run("allowed-deployment");
  await vi.waitFor(async () =>
    expect((await there.status(allowed.request))?.state).toBe("completed"),
  );
  expect(await readFile(marker, "utf8")).toBe("ran\n");
  expect(await settings.take(context, allowed.request, "repeat-allowed")).toEqual({
    state: "completed",
  });
  await writeFile(marker, "");
  removeBeforeTake = true;
  const next = await run("later-deployment");
  await vi.waitFor(async () =>
    expect((await there.status(next.request))?.state).toBe("invalidated"),
  );
  expect((await settings.view()).rules).toEqual([]);
  expect(await readFile(marker, "utf8").catch(() => "")).toBe("");
  expect(await settings.take(context, next.request, "take-again")).toEqual({
    state: "invalidated",
  });
}, 15_000);
