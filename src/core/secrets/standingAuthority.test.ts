import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { evaluateRules, ProtectedAuthority, type Rule } from "./authority";
import { RootKeys, sha256 } from "./custody";

// INFI-7: one credential's standing approval is scoped to the live project,
// never overrides Ask or Never, and expires when the sealed record changes.
const revision = sha256("staging deployment credential record");
const projectRule: Rule = {
  id: "staging-project",
  effect: "allow",
  secret: "staging-deploy",
  scope: { kind: "project", project: "project-website", revision },
};
const operation = sha256("/bin/sh scripts/deploy-staging.sh");

describe("standing credential authority", () => {
  it("accepts only an explicit valid standing scope, preserving legacy validation", async () => {
    const custody = disposableCustody();
    const keys = await RootKeys.open(custody, { initialize: true, hasRecords: false });
    if (typeof keys === "string") throw new Error(keys);
    const authority = await ProtectedAuthority.load(
      scratchDir("standing-authority-"),
      keys,
      custody,
    );
    if (typeof authority === "string") throw new Error(authority);
    const save = (rule: Rule) =>
      authority.save(authority.proposal({ rules: [rule], devices: [] }).authority);
    expect(await save({ id: "missing-scope", effect: "allow", secret: "staging-deploy" })).toBe(
      "invalid",
    );
    expect(await save({ ...projectRule, scope: { kind: "project", project: "", revision } })).toBe(
      "invalid",
    );
    expect(await save({ ...projectRule, operation })).toBe("invalid");
    expect(await save(projectRule)).toBe("stored");
  });

  it("requires the selected project and exact credential revision", () => {
    const revisions = { "staging-deploy": revision };
    expect(
      evaluateRules([projectRule], ["staging-deploy"], operation, {
        project: "project-website",
        revisions,
      }).effect,
    ).toBe("allow");
    expect(
      evaluateRules([projectRule], ["staging-deploy"], operation, {
        project: "project-other",
        revisions,
      }).effect,
    ).toBe("ask");
    expect(evaluateRules([projectRule], ["staging-deploy"], operation, { revisions }).effect).toBe(
      "ask",
    );
    expect(
      evaluateRules([projectRule], ["staging-deploy"], operation, {
        project: "project-website",
        revisions: { "staging-deploy": sha256("replacement record") },
      }).effect,
    ).toBe("ask");
    expect(evaluateRules([projectRule], ["staging-deploy"], operation).effect).toBe("ask");
  });

  it("covers Scratch only with all-projects scope and still evaluates every secret", () => {
    const all: Rule = { ...projectRule, scope: { kind: "all-projects", revision } };
    const context = { project: "scratch", revisions: { "staging-deploy": revision } };
    expect(evaluateRules([all], ["staging-deploy"], operation, context).effect).toBe("allow");
    expect(
      evaluateRules([all], ["staging-deploy"], operation, { revisions: context.revisions }).effect,
    ).toBe("ask");
    expect(evaluateRules([all], ["staging-deploy", "staging-db"], operation, context).effect).toBe(
      "ask",
    );
  });

  it("answers a broad Ask only for the exact separately confirmed operation", () => {
    const context = { project: "project-website", revisions: { "staging-deploy": revision } };
    const ask: Rule = { id: "ask", effect: "ask", secret: "staging-deploy" };
    const exact: Rule = {
      id: "exact",
      effect: "allow",
      secret: "staging-deploy",
      operation,
      answeredAsks: [ask.id],
    };
    expect(
      evaluateRules([projectRule, ask, exact], ["staging-deploy"], operation, context).effect,
    ).toBe("allow");
    expect(
      evaluateRules(
        [projectRule, ask, exact],
        ["staging-deploy"],
        sha256("/bin/sh scripts/other.sh"),
        context,
      ).effect,
    ).toBe("ask");
    const laterAsk: Rule = { id: "new-ask", effect: "ask", secret: "staging-deploy" };
    expect(
      evaluateRules([projectRule, ask, exact, laterAsk], ["staging-deploy"], operation, context)
        .effect,
    ).toBe("ask");
  });

  it("keeps existing Ask and Never ahead of the standing allowance", () => {
    const context = { project: "project-website", revisions: { "staging-deploy": revision } };
    const ask: Rule = { id: "ask", effect: "ask", secret: "staging-deploy" };
    const never: Rule = { id: "never", effect: "never", secret: "staging-deploy" };
    expect(evaluateRules([projectRule, ask], ["staging-deploy"], operation, context).effect).toBe(
      "ask",
    );
    expect(
      evaluateRules([projectRule, ask, never], ["staging-deploy"], operation, context).effect,
    ).toBe("never");
  });
});
