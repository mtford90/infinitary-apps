import { afterEach, describe, expect, it, vi } from "vitest";
import { holdBrowserWatch } from "./browserWatch";

/**
 * A browser the captain opened keeps running while its view is hidden
 * (docs/task-browser.md, "A browser you open"): the main process ends a
 * window's watch on its first unwatch, so the view's release must not end
 * the watch the hidden browser's hold still needs.
 */

function bridge() {
  const calls: string[] = [];
  vi.stubGlobal("window", {
    infinitary: {
      browser: {
        watch: async (taskId: string) => {
          calls.push(`watch ${taskId}`);
        },
        unwatch: async (taskId: string) => {
          calls.push(`unwatch ${taskId}`);
        },
      },
    },
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a window's browser watches, counted", () => {
  it("watches once for the view and the hold, and stops only when both let go", () => {
    const calls = bridge();
    const hold = holdBrowserWatch("t1");
    const view = holdBrowserWatch("t1");
    view();
    expect(calls).toEqual(["watch t1"]);
    hold();
    expect(calls).toEqual(["watch t1", "unwatch t1"]);
  });

  it("counts a release that runs twice once", () => {
    const calls = bridge();
    const hold = holdBrowserWatch("t1");
    const view = holdBrowserWatch("t1");
    view();
    view();
    expect(calls).toEqual(["watch t1"]);
    hold();
    expect(calls).toEqual(["watch t1", "unwatch t1"]);
  });

  it("counts each task's watch apart", () => {
    const calls = bridge();
    const one = holdBrowserWatch("t1");
    const two = holdBrowserWatch("t2");
    one();
    expect(calls).toEqual(["watch t1", "watch t2", "unwatch t1"]);
    two();
  });
});
