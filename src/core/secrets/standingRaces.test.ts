import { realpathSync } from "node:fs";
import type { Card } from "@shared/cards";
import { SECRET_ROW_VALUE, SECRETS_WORDS, secretRowField } from "@shared/secrets";
import { describe, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { ProtectedSecrets } from "./protected";
import { SecretsSettings } from "./settings";

// INFI-7: a concurrent removal stays removed and an unchanged waiting use keeps its approval choices.
async function fixture() {
  const cwd = realpathSync(scratchDir("standing-race-work-"));
  const backend = await ProtectedSecrets.open({
    dir: scratchDir("standing-race-home-"),
    custody: disposableCustody(),
    initialize: true,
    environment: hostEnv,
    authentication: { available: async () => true, confirm: async () => true },
    beforeStandingRules: () => {},
    projectForUse: () => ({ id: "project-web", name: "Website", key: "WEB" }),
  });
  const entry = await backend.putSecret(
    "staging-deploy",
    "Staging deploy",
    Buffer.from("invented-staging-token"),
    { discoverable: true },
  );
  if (!entry) throw Error("No credential");
  const snapshot = backend.authority();
  const initial = backend.proposeAuthority(
    {
      rules: [
        {
          id: "standing",
          effect: "allow",
          secret: entry.ref,
          scope: { kind: "project", project: "project-web", revision: entry.revision },
        },
        { id: "ask-all", effect: "ask", secret: entry.ref },
      ],
      devices: [],
    },
    snapshot,
  );
  if (!initial) throw Error("No initial proposal");
  const proof = await backend.confirmAuthority(
    initial.digest,
    Date.now() + 60000,
    "Set up decisions",
  );
  expect(await backend.saveAuthority(initial.authority, proof)).toBe("stored");
  const cards: Omit<Card, "author" | "priority" | "status" | "createdAt">[] = [];
  const settings = new SecretsSettings({
    open: async () => backend,
    raise: (card) => {
      cards.push(card);
    },
    withdraw: () => {},
    changed: () => {},
    taskOpen: () => true,
    taskTitle: () => "Deploy",
  });
  await settings.view();
  const pauseMetadata = () => {
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
        entered = resolve;
      }),
      wait = new Promise<void>((resolve) => {
        release = resolve;
      });
    const metadata = backend.metadata.bind(backend);
    vi.spyOn(backend, "metadata").mockImplementationOnce(async () => {
      entered();
      await wait;
      return metadata();
    });
    return { started, release };
  };
  const removeStanding = async () => {
    const current = backend.authority();
    if (!current) throw Error("No authority");
    const proposal = backend.proposeAuthority(
      { rules: current.rules.filter((rule) => rule.id !== "standing"), devices: current.devices },
      current,
    );
    if (!proposal) throw Error("No removal");
    const confirmation = await backend.confirmAuthority(
      proposal.digest,
      Date.now() + 60000,
      "Remove standing access",
    );
    expect(await backend.saveAuthority(proposal.authority, confirmation)).toBe("stored");
  };
  const inject = (task: string, id: string) =>
    settings.commandFor({ task }).inject({
      id,
      reason: "Deploy staging",
      env: { TOKEN: entry.ref },
      argv: ["/usr/bin/true", id],
      cwd,
    });
  return { backend, settings, cards, pauseMetadata, removeStanding, inject };
}

describe("standing approval concurrent removal", () => {
  it("does not offer a local Settings removal from an authority snapshot superseded during metadata", async () => {
    const f = await fixture();
    const initial = await f.settings.view();
    const pending = f.pauseMetadata();
    const changing = f.settings.action({
      kind: "save-rules",
      rules: initial.rules.filter((rule) => rule.id !== "ask-all"),
    });
    await pending.started;
    await f.removeStanding();
    pending.release();
    const result = await changing;
    expect(result.question).toBeNull();
    expect(f.backend.authority()?.rules.map((rule) => rule.id)).toEqual(["ask-all"]);
    vi.restoreAllMocks();
  });
  it.each(["single", "grouped"] as const)(
    "redraws a %s waiting card after its exact proposal goes stale",
    async (mode) => {
      const f = await fixture();
      const first = await f.inject("task-a", "one");
      expect(first.state).toBe("waiting");
      const second = mode === "grouped" ? await f.inject("task-b", "two") : undefined;
      const old = f.cards.at(-1);
      const effect = old?.actions.find((action) => action.label === SECRETS_WORDS.always)?.effect;
      if (effect?.kind !== "host" || !effect.arg) throw Error("No Always action");
      const pending = f.pauseMetadata();
      const click = f.settings.decide(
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
      await pending.started;
      await f.removeStanding();
      pending.release();
      await click;
      const updated = f.cards.at(-1);
      expect(updated).not.toBe(old);
      expect(
        updated?.actions.find((action) => action.label === SECRETS_WORDS.always)?.effect,
      ).not.toEqual(effect);
      const view = await f.settings.view();
      expect(view.uses.find((use) => use.request === first.request)?.state).toBe("waiting");
      if (second)
        expect(view.uses.find((use) => use.request === second.request)?.state).toBe("waiting");
      expect(f.backend.authority()?.rules.map((rule) => rule.id)).toEqual(["ask-all"]);
      await f.settings.commandFor({ task: "task-a" }).cancel(first.request);
      if (second) await f.settings.commandFor({ task: "task-b" }).cancel(second.request);
      vi.restoreAllMocks();
    },
  );
});
