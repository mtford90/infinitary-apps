import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import {
  closeOpened,
  opened,
  serviceIn,
  task,
} from "../../../../../tests/helpers/mcpIntegrationHome";
import { serveSignInNotes } from "../../../../../tests/helpers/mcpSignInStandIn";
import { SAMPLE_NOTES } from "../../../../../tests/helpers/mcpStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { McpSignInStore } from "./store";

afterEach(closeOpened);

it("keeps a long OAuth scope through restart and renewal, as required for PostHog", async () => {
  const root = scratchDir("mcp-long-scope-");
  const keys = integrationKeys();
  const scopes = Array.from({ length: 240 }, (_, n) => `project:${n}:read`);
  const standIn = await serveSignInNotes("modern", { listed: scopes, rotate: true });
  let browsed: Promise<string> | undefined;
  const first = serviceIn(root, keys.keys, {
    open: async (page) => {
      browsed = standIn.browse(page);
    },
  });
  opened.push({
    service: first.service,
    close: () => {
      first.close();
      void standIn.close();
    },
  });
  await first.service.add("mcp", { name: "Notes", runs: standIn.url }, true);
  await browsed;
  const saved = new McpSignInStore(root).read();
  expect(saved?.[0]?.scope).toBe(scopes.join(" "));
  expect(scopes.join(" ").length).toBeGreaterThan(3009);
  await first.service.dispose();
  const next = serviceIn(root, keys.keys);
  opened.push({ service: next.service, close: next.close });
  allowIntegrationReads(next.service);
  const result = await next.service.call(task, "Notes", "list_notes", {}, "Read the notes.");
  expect(result.refused).toBeUndefined();
  expect(result.text).toContain(`1. ${SAMPLE_NOTES[0]}`);
  expect(standIn.renewals).toHaveLength(1);
  expect(new McpSignInStore(root).read()?.[0]?.scope).toBe(scopes.join(" "));
});

it("keeps valid MCP sign-ins when another saved record is malformed", () => {
  const root = scratchDir("mcp-bad-sign-in-");
  const store = new McpSignInStore(root);
  const good = {
    id: "mcp-notes",
    issuer: "https://example.com",
    token: "https://example.com/token",
    clientId: "notes",
    clientAuth: "none" as const,
    signedInAt: 1,
  };
  store.write([good]);
  const file = join(root, "mcp-sign-ins.json");
  const content = JSON.parse(readFileSync(file, "utf8"));
  content.signIns.unshift({ id: "broken" });
  writeFileSync(file, JSON.stringify(content));
  expect(store.read()).toEqual([good]);
});
