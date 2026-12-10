import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ProtectedSecrets } from "./protected";
import { SecretsSettings } from "./settings";

// INFI-7: a credential's standing suggestion is explicit, advisory, and
// does not transfer to a replacement.
describe("standing suggestion in Secrets settings", () => {
  it("updates only the selected current credential and resets on replacement", async () => {
    const dir = scratchDir("standing-settings-");
    const custody = disposableCustody();
    const settings = new SecretsSettings({
      open: (initialize) =>
        ProtectedSecrets.open({
          dir,
          custody,
          initialize,
          environment: () => ({}),
          authentication: { available: async () => true, confirm: async () => true },
        }),
      raise: () => {},
      withdraw: () => {},
      changed: () => {},
    });
    const first = await settings.put({
      ref: "staging-deploy",
      label: "Staging deploy token",
      value: "invented-staging-token",
      expectedVersion: 0,
      expectedRevision: null,
      environment: "Staging",
    });
    const entry = first.entries.find((one) => one.ref === "staging-deploy");
    if (!entry) throw new Error("Credential was not saved");
    expect(entry.standingSuggestion).toBeUndefined();
    const marked = await settings.standingSuggestion({
      ref: entry.ref,
      revision: entry.revision,
      enabled: true,
    });
    expect(marked.entries.find((one) => one.ref === entry.ref)?.standingSuggestion).toBe(true);
    const reopened = await ProtectedSecrets.open({
      dir,
      custody,
      initialize: false,
      environment: () => ({}),
      authentication: { available: async () => true, confirm: async () => true },
    });
    expect(reopened.standingSuggested(entry.ref, entry.revision)).toBe(true);
    const replaced = await settings.put({
      ref: entry.ref,
      label: entry.label,
      value: "invented-replacement-token",
      expectedVersion: entry.version,
      expectedRevision: entry.revision,
      environment: "Staging",
    });
    const current = replaced.entries.find((one) => one.ref === entry.ref);
    expect(current?.standingSuggestion).toBeUndefined();
    const stale = await settings.standingSuggestion({
      ref: entry.ref,
      revision: entry.revision,
      enabled: true,
    });
    expect(stale.entries.find((one) => one.ref === entry.ref)?.standingSuggestion).toBeUndefined();
  });
});
