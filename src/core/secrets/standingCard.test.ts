import { realpathSync } from "node:fs";
import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { asAView } from "../askedFromAView";
import { hostEnv } from "../hostEnv";
import { ProtectedSecrets } from "./protected";
import { SecretsSettings } from "./settings";

// INFI-7: a recommendation follows the explicit preference only; one
// standing click saves one selected secret and never launches other rows.
describe("standing approval on trusted Secrets cards", () => {
  it("leaves the choice unselected and saves just one row's selected secret", async () => {
    const dir = scratchDir("standing-card-");
    const custody = disposableCustody();
    const cards: Omit<Card, "author" | "priority" | "status" | "createdAt">[] = [];
    let confirmations = 0;
    const settings = new SecretsSettings({
      open: (initialize) =>
        ProtectedSecrets.open({
          dir,
          custody,
          initialize,
          environment: hostEnv,
          beforeStandingRules: () => {},
          authentication: {
            available: async () => true,
            confirm: async () => {
              confirmations++;
              return true;
            },
          },
          projectForUse: () => ({ id: "project-website", name: "Website" }),
        }),
      raise: (card) => {
        cards.push(card);
      },
      withdraw: () => {},
      changed: () => {},
      taskOpen: () => true,
      taskTitle: (task) => task,
    });
    const put = (ref: string, label: string) =>
      settings.put({
        ref,
        label,
        value: `invented-${ref}`,
        expectedVersion: 0,
        expectedRevision: null,
        environment: "",
      });
    const firstView = await put("staging-key", "Test key");
    await put("deploy-key", "Deploy key");
    const first = firstView.entries.find((entry) => entry.ref === "staging-key");
    if (!first) throw new Error("Credential missing");
    const cwd = realpathSync(scratchDir("standing-card-work-"));
    const inject = (task: string, ref: string, id: string) =>
      settings
        .commandFor({ task })
        .inject({ id, reason: "Check staging", env: { TOKEN: ref }, argv: ["/usr/bin/true"], cwd });
    const one = await inject("task-a", first.ref, "first-use");
    let card = cards.at(-1);
    expect(card?.body).not.toContain(m.secretsStandingRecommended());
    expect(card?.body).toContain('<option value="">');
    await settings.standingSuggestion({
      ref: first.ref,
      revision: first.revision,
      enabled: true,
    });
    expect(cards.at(-1)?.body).toContain(m.secretsStandingRecommended());
    await settings.standingSuggestion({ ref: first.ref, revision: first.revision, enabled: false });
    expect(cards.at(-1)?.body).not.toContain(m.secretsStandingRecommended());
    expect(cards.at(-1)?.body).toContain('<option value="">');
    await settings.standingSuggestion({ ref: first.ref, revision: first.revision, enabled: true });
    const two = await inject("task-b", "deploy-key", "second-use");
    card = cards.at(-1);
    expect(card?.body).toContain(m.secretsStandingRecommended());
    expect(card?.body).not.toContain("data-inf-recommended");
    let effect = card?.actions.find((action) => action.label === m.secretsStandingSave())?.effect;
    if (effect?.kind !== "host" || !effect.arg) throw new Error("Standing action missing");
    await settings.decide(effect.arg, "card", undefined, []);
    expect(confirmations).toBe(0);
    expect((await settings.view()).rules).toEqual([]);
    card = cards.at(-1);
    effect = card?.actions.find((action) => action.label === m.secretsStandingSave())?.effect;
    if (effect?.kind !== "host" || !effect.arg) throw new Error("Standing action missing");
    await settings.decide(effect.arg, "card", undefined, [
      { name: "standing-choice", values: [JSON.stringify([one.request, first.ref, "project"])] },
    ]);
    const view = await settings.view();
    expect(confirmations).toBe(1);
    expect(view.rules).toMatchObject([
      { secret: first.ref, scope: { kind: "project", project: "project-website" } },
    ]);
    expect(view.uses.find((use) => use.request === one.request)?.state).toBe("invalidated");
    expect(view.uses.find((use) => use.request === two.request)?.state).toBe("waiting");
    const oldWindow = await asAView(() => settings.view(), { view: "paired-computer" });
    expect(oldWindow.rules[0]?.scope).toBeUndefined();
    expect(oldWindow.rules[0]?.note).toContain(m.secretsStandingRisk());
    expect(
      oldWindow.entries.find((entry) => entry.ref === first.ref)?.standingSuggestion,
    ).toBeUndefined();
    const replaced = await settings.put({
      ref: first.ref,
      label: first.label,
      value: "invented-rotated-token",
      expectedVersion: first.version,
      expectedRevision: first.revision,
      environment: "",
    });
    expect(replaced.rules).toEqual([]);
    await settings.commandFor({ task: "task-b" }).cancel(two.request);
  });
});
