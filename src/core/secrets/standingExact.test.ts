import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import { SECRET_ROW_VALUE, SECRETS_WORDS, secretRowField } from "@shared/secrets";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { markStandingSecretFormat, recordPersistedFormat } from "../storage/savedDataCompatibility";
import { ProtectedSecrets } from "./protected";
import { SecretsSettings } from "./settings";

// INFI-7: an exact approval never removes a broader Ask to activate standing access.
describe("exact approvals alongside standing rules", () => {
  it.each([
    ["single", true, true],
    ["grouped", true, true],
    ["single", false, true],
    ["grouped", false, true],
    ["grouped", false, false],
  ] as const)(
    "keeps unrelated commands asking after %s Always allow (standing: %s, Ask: %s)",
    async (mode, standing, hasAsk) => {
      const dir = scratchDir("standing-exact-");
      const cwd = realpathSync(scratchDir("standing-exact-work-"));
      recordPersistedFormat(dir);
      const marker = join(dir, "saved-data-format.json");
      const custody = disposableCustody();
      const cards: Omit<Card, "author" | "priority" | "status" | "createdAt">[] = [];
      let owner: ProtectedSecrets | undefined;
      const settings = new SecretsSettings({
        open: async (initialize) =>
          (owner = await ProtectedSecrets.open({
            dir,
            custody,
            initialize,
            environment: hostEnv,
            authentication: { available: async () => true, confirm: async () => true },
            beforeStandingRules: () => markStandingSecretFormat(dir),
            projectForUse: () => ({ id: "project-website", name: "Website", key: "WEB" }),
          })),
        raise: (card) => {
          cards.push(card);
        },
        withdraw: () => {},
        changed: () => {},
        taskOpen: () => true,
        taskTitle: () => "Deploy",
      });
      const view = await settings.put({
        ref: "staging-deploy",
        label: "Staging deploy",
        value: "invented-staging-token",
        environment: "Staging",
        expectedVersion: 0,
        expectedRevision: null,
      });
      const entry = view.entries.find((item) => item.ref === "staging-deploy");
      const backend = owner;
      if (!entry || !backend) throw new Error("Secret owner not opened");
      const proposal = backend.proposeAuthority(
        {
          rules: [
            ...(hasAsk
              ? [{ id: "ask-every-command", effect: "ask" as const, secret: entry.ref }]
              : []),
            ...(standing
              ? [
                  {
                    id: "standing",
                    effect: "allow" as const,
                    secret: entry.ref,
                    scope: {
                      kind: "project" as const,
                      project: "project-website",
                      revision: entry.revision,
                    },
                  },
                ]
              : []),
          ],
          devices: [],
        },
        backend.authority(),
      );
      if (!proposal) throw new Error("No proposal");
      const proof = await backend.confirmAuthority(
        proposal.digest,
        Date.now() + 60000,
        "Keep asking",
      );
      expect(await backend.saveAuthority(proposal.authority, proof)).toBe("stored");
      expect(JSON.parse(readFileSync(marker, "utf8")).revision).toBe(standing ? 2 : 1);
      const input = (id: string, arg: string) => ({
        id,
        reason: "Deploy staging",
        env: { TOKEN: entry.ref },
        argv: ["/usr/bin/true", arg],
        cwd,
      });
      const first = await settings.commandFor({ task: "task-a" }).inject(input("first", "--one"));
      expect(first.state).toBe("waiting");
      const second =
        mode === "grouped"
          ? await settings.commandFor({ task: "task-b" }).inject(input("second", "--two"))
          : undefined;
      if (second) expect(second.state).toBe("waiting");
      const effect = cards
        .at(-1)
        ?.actions.find((item) => item.label === SECRETS_WORDS.always)?.effect;
      if (effect?.kind !== "host" || !effect.arg) throw new Error("No exact approval");
      await settings.decide(
        effect.arg,
        "card",
        undefined,
        second
          ? [
              { name: secretRowField(first.request), values: [SECRET_ROW_VALUE] },
              { name: secretRowField(second.request), values: [SECRET_ROW_VALUE] },
            ]
          : undefined,
      );
      expect(JSON.parse(readFileSync(marker, "utf8")).revision).toBe(standing || hasAsk ? 2 : 1);
      if (!hasAsk)
        expect(backend.authority()?.rules.every((rule) => rule.answeredAsks === undefined)).toBe(
          true,
        );
      const exact = await backend.check(input("exact", "--one"), { task: "task-a" });
      const unrelated = await backend.check(input("unrelated", "--other"), { task: "task-a" });
      expect(exact).toMatchObject({ decision: "allow" });
      expect(unrelated).toMatchObject({ decision: "ask" });
      expect(backend.authority()?.rules.some((rule) => rule.id === "ask-every-command")).toBe(
        hasAsk,
      );
    },
  );
});
