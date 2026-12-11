import type { HostBrowserOpen, HostBrowserPage, HostChromeFallback } from "@core/host";
import { describe, expect, it } from "vitest";
import { ENGINE_SWITCH, installedEngineOrder, openInEngine } from "./engineChoice";

const input = {} as HostBrowserOpen;
const pageIn = (kind: "chrome" | "edge" | "built-in") =>
  ({
    engine: kind === "built-in" ? { kind } : { kind, version: "157.0.0.0" },
  }) as HostBrowserPage;

function openWith(chrome?: HostChromeFallback | Error, edge?: HostChromeFallback) {
  const tried: string[] = [];
  const lines: string[] = [];
  const open = (env: NodeJS.ProcessEnv = {}) =>
    openInEngine(input, {
      installed: installedEngineOrder(env).map((kind) => ({
        kind,
        open: async () => {
          tried.push(kind);
          const failure = kind === "chrome" ? chrome : edge;
          if (failure instanceof Error) throw failure;
          if (failure) throw Object.assign(new Error(failure), { reason: failure });
          return pageIn(kind);
        },
      })),
      builtIn: async () => {
        tried.push("built-in");
        return pageIn("built-in");
      },
      declined: (error) =>
        error instanceof Error && "reason" in error
          ? { reason: error.reason as HostChromeFallback }
          : undefined,
      log: (line) => lines.push(line),
    });
  return { open, tried, lines };
}

describe("which engine a task browser opens in", () => {
  // The approved task-browser default (INFI-50) must not even try an installed engine.
  it.each([{}, { [ENGINE_SWITCH]: "built-in" }, { [ENGINE_SWITCH]: "unrecognized" }])(
    "opens only built-in for %j",
    async (env) => {
      const { open, tried } = openWith();
      expect((await open(env)).engine).toEqual({ kind: "built-in" });
      expect(tried).toEqual(["built-in"]);
    },
  );

  it.each(["chrome", "edge"] as const)("opens only %s when the trial names it", async (kind) => {
    const { open, tried } = openWith();
    expect((await open({ [ENGINE_SWITCH]: kind })).engine?.kind).toBe(kind);
    expect(tried).toEqual([kind]);
  });

  it.each(["not-installed", "too-old", "would-not-start"] as const)(
    "uses built-in when a Chrome trial declines (%s) and records why",
    async (reason) => {
      const { open, tried, lines } = openWith(reason);
      expect((await open({ [ENGINE_SWITCH]: "chrome" })).engine).toEqual({
        kind: "built-in",
        fallback: reason,
      });
      expect(tried).toEqual(["chrome", "built-in"]);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(`chrome declined (${reason})`);
    },
  );

  it("uses built-in when an Edge trial declines and records why", async () => {
    const { open, tried, lines } = openWith(undefined, "would-not-start");
    expect((await open({ [ENGINE_SWITCH]: "edge" })).engine).toEqual({
      kind: "built-in",
      fallback: "would-not-start",
    });
    expect(tried).toEqual(["edge", "built-in"]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("edge declined (would-not-start)");
  });

  it("never hides a failure that is not an installed engine declining", async () => {
    const { open, tried } = openWith(new Error("the page broke"));
    await expect(open({ [ENGINE_SWITCH]: "chrome" })).rejects.toThrow("the page broke");
    expect(tried).toEqual(["chrome"]);
  });
});
