import {
  type HostBrowserOpen,
  type HostBrowserPage,
  type HostChromeFallback,
  HostEngineRefused,
} from "@core/host";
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

/**
 * The rule (the managed policy key `disableBuiltInBrowserEngine`,
 * docs/managed-policy.md): under it a task browser opens only in an
 * installed Chrome or Edge, and when neither can, the open is refused with
 * the last typed reason - it never lands on the built-in engine.
 *
 * A bounded check: every engine order a computer may try, every outcome of
 * each installed browser (opens, or declines for each typed reason), with
 * and without the key, run on the real choice. The expected outcome is
 * worked out here from the rule's sentence.
 */
describe("under the managed key no outcome lands on the built-in engine", () => {
  const REASONS: readonly HostChromeFallback[] = [
    "not-installed",
    "too-old",
    "would-not-start",
    "debugging-off",
    "extension-missing",
  ];
  const OUTCOMES = ["opens", ...REASONS] as const;
  const ORDERS = ["built-in", "chrome", undefined] as const;

  it("for every engine order and every outcome of each installed browser", async () => {
    let cases = 0;
    for (const order of ORDERS)
      for (const chrome of OUTCOMES)
        for (const edge of OUTCOMES)
          for (const installedOnly of [true, false]) {
            const tried: string[] = [];
            const outcome = { chrome, edge };
            const env: NodeJS.ProcessEnv = order ? { INFINITARY_TASK_BROWSER_ENGINE: order } : {};
            const kinds = installedEngineOrder(env);
            const result = await openInEngine(
              { ...input, ...(installedOnly ? { installedOnly: true as const } : {}) },
              {
                installed: kinds.map((kind) => ({
                  kind,
                  open: async () => {
                    tried.push(kind);
                    const said = outcome[kind];
                    if (said !== "opens") {
                      throw Object.assign(new Error(said), {
                        reason: said,
                        extension:
                          said === "extension-missing"
                            ? "abcdefghijklmnopabcdefghijklmnop"
                            : undefined,
                      });
                    }
                    return pageIn(kind);
                  },
                })),
                builtIn: async () => {
                  tried.push("built-in");
                  return pageIn("built-in");
                },
                declined: (error) =>
                  error instanceof Error && "reason" in error
                    ? {
                        reason: error.reason as HostChromeFallback,
                        extension: (error as { extension?: string }).extension,
                      }
                    : undefined,
                log: () => undefined,
              },
            ).catch((error: unknown) => error);
            const label = JSON.stringify({ order, chrome, edge, installedOnly });
            // The rule's sentence: the first installed browser that opens wins,
            // and under the key one missing a forced extension ends the choice
            // (the captain's answer to INF-10824's review, F2).
            const stop = installedOnly
              ? kinds.findIndex((kind) => outcome[kind] === "extension-missing")
              : -1;
            const tries = stop >= 0 ? kinds.slice(0, stop + 1) : kinds;
            const opener = tries.find((kind) => outcome[kind] === "opens");
            const lastDeclined = [
              ...tries.slice(0, opener ? tries.indexOf(opener) : tries.length),
            ].at(-1);
            if (opener) {
              expect((result as HostBrowserPage).engine?.kind, label).toBe(opener);
            } else if (installedOnly) {
              expect(result, label).toBeInstanceOf(HostEngineRefused);
              const refused = result as HostEngineRefused;
              const reason = lastDeclined ? outcome[lastDeclined] : "not-installed";
              expect(refused.reason, label).toBe(reason);
              expect(refused.browser, label).toBe(lastDeclined);
              expect(refused.extension, label).toBe(
                reason === "extension-missing" ? "abcdefghijklmnopabcdefghijklmnop" : undefined,
              );
            } else {
              expect((result as HostBrowserPage).engine?.kind, label).toBe("built-in");
            }
            if (installedOnly) expect(tried, label).not.toContain("built-in");
            // No browser after the one missing a forced extension is asked.
            expect(
              tried.filter((kind) => kind !== "built-in"),
              label,
            ).toEqual(opener ? tries.slice(0, tries.indexOf(opener) + 1) : tries);
            cases++;
          }
    // 3 orders x 6 Chrome outcomes x 6 Edge outcomes x with and without the key.
    expect(cases).toBe(3 * 6 * 6 * 2);
  });
});
