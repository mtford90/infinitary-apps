import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { placedSecretBringInputSchema } from "@shared/workSecrets";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import {
  DATABASE_FIELD,
  DEPLOY_FIELD,
  ONE_PASSWORD_FIELDS,
  onePasswordCli,
  WEBHOOK_FIELD,
} from "../../../tests/helpers/onePasswordCli";
import { SecretBringsThere } from "../helper/secretBrings";
import { onePasswordBring, SecretBrings, validSecretBring } from "./bring";
import { SECRET_BRING_WORDS } from "./commandWords";
import { ProtectedSecrets } from "./protected";
import { SecretRequests } from "./requests";

async function home() {
  const cli = onePasswordCli();
  const owner = await ProtectedSecrets.open({
    dir: join(cli.folder, "secrets"),
    custody: disposableCustody(),
    initialize: true,
    environment: cli.environment,
    authentication: { available: async () => true, confirm: async () => true },
  });
  const cards: Parameters<ConstructorParameters<typeof SecretBrings>[0]["raise"]>[0][] = [];
  const bring = new SecretBrings({
    owner: async () => owner,
    offered: true,
    environment: cli.environment,
    raise: (card) => cards.push(card),
    withdraw: () => {},
    changed: () => {},
    brought: () => {},
  });
  const request = onePasswordBring("staging-keys", "Deploy to staging", ONE_PASSWORD_FIELDS);
  const ask = bring.commandFor("task");
  const pass = () => {
    const id = cards.at(-1)?.actions.find((a) => a.default)?.id;
    if (!id) throw new Error("No bring was offered.");
    return id;
  };
  return { cli, owner, bring, cards, request, ask, pass };
}

// Issue #983: the person's selected exact fields are the only source reads.
describe("1Password field bring", () => {
  it.each(["op://Staging/Deploy", "op://Staging/Deploy/password?attribute=otp", "--help"])(
    "refuses %s as a field reference",
    (reference) => {
      expect(
        validSecretBring(onePasswordBring("keys", "Deploy", [{ reference, name: "Key" }])),
      ).toBe(false);
    },
  );

  it("an empty or declined selection does not touch 1Password", async () => {
    const h = await home();
    expect(await h.ask.bring(h.request)).toEqual({ bring: h.request.id, state: "waiting" });
    expect(await h.bring.bringInto({ pass: h.pass(), picked: [] })).toMatchObject({
      brought: false,
    });
    expect(h.cli.reads()).toEqual([]);
    const decline = h.cards.at(-1)?.actions.find((action) => action.declines)?.id;
    if (!decline) throw new Error("No decline was offered.");
    await h.bring.decide(decline);
    expect(await h.ask.bringStatus(h.request.id)).toEqual({
      bring: h.request.id,
      state: "not-brought",
    });
    expect(h.cli.reads()).toEqual([]);
    expect(await h.owner.metadata()).toEqual([]);
  });

  it("a replaced CLI cannot spend a waiting approval", async () => {
    const h = await home();
    expect(await h.ask.bring(h.request)).toEqual({ bring: h.request.id, state: "waiting" });
    appendFileSync(h.cli.op, "\nexit 99\n");
    await h.bring.bringInto({ pass: h.pass(), picked: ["s1"] });
    expect(await h.ask.bringStatus(h.request.id)).toEqual({
      bring: h.request.id,
      state: "changed",
    });
    expect(h.cli.reads()).toEqual([]);
    expect(await h.owner.metadata()).toEqual([]);
  });

  it("a denied second read keeps none and reports no CLI output", async () => {
    const h = await home();
    h.cli.reject(DATABASE_FIELD.reference);
    await h.ask.bring(h.request);
    const pass = h.pass();
    await h.bring.bringInto({ pass, picked: ["s1", "s2"] });
    expect(await h.ask.bringStatus(h.request.id)).toEqual({
      bring: h.request.id,
      state: "failed",
      exitCode: 4,
      why: SECRET_BRING_WORDS.onePasswordFailed,
    });
    expect(await h.owner.metadata()).toEqual([]);
    expect(await h.bring.bringInto({ pass, picked: ["s1", "s2"] })).toMatchObject({
      brought: false,
    });
    expect(h.cli.reads()).toEqual([DEPLOY_FIELD.reference, DATABASE_FIELD.reference]);
  });

  it("a kept field reaches its approved recipient without changing its bytes", async () => {
    const h = await home();
    await h.ask.bring(h.request);
    await h.bring.bringInto({ pass: h.pass(), picked: ["s1"] });
    const [entry] = await h.owner.metadata();
    expect(entry).toMatchObject({ label: DEPLOY_FIELD.name, discoverable: true });
    if (!entry) throw new Error("No field was kept.");
    const program = join(h.cli.folder, "check-deploy");
    writeFileSync(program, `#!/bin/sh\n[ "$DEPLOY_KEY" = '${DEPLOY_FIELD.value}' ]\n`, {
      mode: 0o755,
    });
    const requests = new SecretRequests(h.owner);
    const receipt = await requests.inject({
      id: "check-deploy",
      reason: "Check the protected deploy key",
      env: { DEPLOY_KEY: entry.ref },
      argv: [program],
      cwd: h.cli.folder,
    });
    expect(receipt.state).toBe("waiting");
    const pending = requests.pending(receipt.request);
    if (!pending) throw new Error("The use did not ask for approval.");
    const proof = await h.owner.confirmUse(
      receipt.request,
      pending.digest,
      pending.expires,
      "Check",
    );
    await requests.approve(receipt.request, proof);
    expect(await requests.status(receipt.request)).toMatchObject({
      state: "completed",
      exitCode: 0,
    });
  });

  it("a work computer sends references to a compatible home, not its own executable or values", async () => {
    const h = await home();
    const computer = { id: "build", label: "Build computer" };
    const traffic: unknown[] = [];
    let takes = false;
    const elsewhere = new SecretBringsThere({
      takesOnePassword: () => takes,
      environment: () => {
        throw new Error("The work computer must not bind a CLI.");
      },
      home: async (input) => {
        traffic.push(input);
        return h.bring.elsewhere("task", computer, placedSecretBringInputSchema.parse(input));
      },
    });
    expect(await elsewhere.bring(h.request)).toMatchObject({ state: "unavailable" });
    expect(traffic).toEqual([]);
    takes = true;
    expect(await elsewhere.bring(h.request)).toMatchObject({ state: "waiting" });
    expect(traffic).toEqual([
      {
        op: "one-password",
        id: h.request.id,
        reason: h.request.reason,
        fields: ONE_PASSWORD_FIELDS,
      },
    ]);
    expect(h.cli.reads()).toEqual([]);
    await h.bring.bringInto({ pass: h.pass(), picked: ["s3"] });
    expect(h.cli.reads()).toEqual([WEBHOOK_FIELD.reference]);
    expect(await elsewhere.bringStatus(h.request.id)).toMatchObject({
      state: "kept",
      secrets: [
        { name: DEPLOY_FIELD.name, outcome: "skipped" },
        { name: DATABASE_FIELD.name, outcome: "skipped" },
        { name: WEBHOOK_FIELD.name, outcome: "kept" },
      ],
    });
  });
});
