import { describe, expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { requestDecisions } from "./requestDecisions";

const request = { url: "https://accounts.google.com/signin", topLevel: true };

describe("window request decisions (INFI-68)", () => {
  it("cancels Chromium's pending request on disconnect and cannot release it with a late yes", async () => {
    const policy = deferred<boolean>();
    const picked = deferred<string>();
    const gate = requestDecisions({
      generation: "window-visit-1",
      decide: (generation) => {
        picked.resolve(generation);
        return policy.promise;
      },
    });
    const outcomes: boolean[] = [];
    gate.ask(
      request,
      () => true,
      (allowed) => outcomes.push(allowed),
    );
    expect(await picked.promise).toBe("window-visit-1");
    expect(outcomes).toEqual([]);
    gate.end();
    expect(outcomes).toEqual([false]);
    policy.resolve(true);
    await policy.promise;
    await Promise.resolve();
    expect(outcomes).toEqual([false]);
  });

  it("refuses an answer after its native page was destroyed", async () => {
    const policy = deferred<boolean>();
    const picked = deferred<void>();
    const outcome = deferred<boolean>();
    let alive = true;
    const gate = requestDecisions({
      generation: "window-visit-2",
      decide: () => {
        picked.resolve();
        return policy.promise;
      },
    });
    gate.ask(request, () => alive, outcome.resolve);
    await picked.promise;
    alive = false;
    policy.resolve(true);
    await expect(outcome.promise).resolves.toBe(false);
  });

  it("refuses an unanswered request when the authority stops responding", async () => {
    vi.useFakeTimers();
    try {
      const policy = deferred<boolean>();
      const outcome = deferred<boolean>();
      const gate = requestDecisions({ generation: "window-visit-3", decide: () => policy.promise });
      gate.ask(request, () => true, outcome.resolve);
      await vi.runAllTimersAsync();
      await expect(outcome.promise).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
