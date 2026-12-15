import type { BrowserViewer } from "@core/browser/browserViews";
import { describe, expect, it } from "vitest";
import { BrowserWatches } from "./browserWatches";

/**
 * This computer's windows share one connection to the first mate, which holds
 * a browser the captain opened for the whole connection (docs/task-browser.md,
 * "A browser you open"). The captain's approved plan: Hide keeps the page
 * running without its pictures, and the loss of the window that opened it
 * ends it, as Close does.
 */

function window(): BrowserViewer & { close: () => void } {
  const gone: (() => void)[] = [];
  return {
    show: () => {},
    onGone: (listener) => gone.push(listener),
    close: () => {
      for (const listener of gone.splice(0)) listener();
    },
  };
}

function connection() {
  const asked: string[] = [];
  const watches = new BrowserWatches(async (channel, args) => {
    asked.push(`${channel} ${args.join(" ")}`);
    return { ok: true };
  });
  return { asked, watches };
}

describe("#928: display pixels travel only to a home that understands them", () => {
  it("gives a resting JPEG only to a window that can display more pixels", async () => {
    const watches = new BrowserWatches(
      async () => ({ watching: true }),
      undefined,
      () => true,
    );
    const standard = window();
    const retina = window();
    const seenByStandard: string[] = [];
    const seenByRetina: string[] = [];
    standard.show = ({ data }) => seenByStandard.push(data);
    retina.show = ({ data }) => seenByRetina.push(data);
    await watches.view("inf:browser:watch", ["b1", { width: 1280, height: 800 }], standard);
    await watches.view("inf:browser:watch", ["b1", { width: 2560, height: 1600 }], retina);
    const box = { taskId: "b1", width: 1280, height: 800 };
    watches.show({ ...box, data: "stream" });
    watches.show({ ...box, data: "detail", resting: true });
    expect(seenByStandard).toEqual(["stream"]);
    expect(seenByRetina).toEqual(["stream", "detail"]);
  });

  it("uses the largest active display after reconnect and keeps the original legacy watch", async () => {
    const asked: unknown[][] = [];
    let modern = false;
    const watches = new BrowserWatches(
      async (channel, args) => {
        asked.push([channel, ...args]);
        return { watching: true };
      },
      undefined,
      () => modern,
    );
    const standard = window();
    const retina = window();
    const standardDisplay = { width: 1280, height: 800 };
    const retinaDisplay = { width: 2560, height: 1600 };
    await watches.view("inf:browser:watch", ["b1", standardDisplay], standard);
    await watches.view("inf:browser:watch", ["b1", retinaDisplay], retina);
    modern = true;
    watches.again();
    await watches.view("inf:browser:unwatch", ["b1"], retina);
    expect(asked).toEqual([
      ["inf:browser:watch", "b1"],
      ["inf:browser:watch", "b1", retinaDisplay],
      ["inf:browser:watch", "b1", standardDisplay],
    ]);
  });
});

describe("a browser the captain opened from a window here", () => {
  it("ends the watch on Hide, and Closes the browser once the window that opened it goes", async () => {
    const { asked, watches } = connection();
    const own = window();
    watches.launchedFrom(own, { ok: true, taskId: "b1" });
    await watches.view("inf:browser:watch", ["b1"], own);
    await watches.view("inf:browser:unwatch", ["b1"], own);
    expect(asked).toEqual(["inf:browser:watch b1", "inf:browser:unwatch b1"]);
    own.close();
    expect(asked).toEqual([
      "inf:browser:watch b1",
      "inf:browser:unwatch b1",
      "inf:browser:stop b1",
    ]);
  });

  it("stays while another window here that showed it lives", () => {
    const { asked, watches } = connection();
    const first = window();
    const second = window();
    watches.launchedFrom(first, { ok: true, taskId: "b1" });
    watches.launchedFrom(second, { ok: true, taskId: "b1" });
    first.close();
    expect(asked).toEqual([]);
    second.close();
    expect(asked).toEqual(["inf:browser:stop b1"]);
  });

  it("holds nothing for a refused launch, and stops no other task's browser", async () => {
    const { asked, watches } = connection();
    const own = window();
    watches.launchedFrom(own, {
      ok: false,
      text: "This computer already runs as many task browsers as it can.",
    });
    await watches.view("inf:browser:watch", ["crew-task"], own);
    own.close();
    expect(asked).toEqual(["inf:browser:watch crew-task", "inf:browser:unwatch crew-task"]);
  });

  it("carries the hold to the connection that follows this one", () => {
    const { watches } = connection();
    const next = connection();
    const own = window();
    watches.launchedFrom(own, { ok: true, taskId: "b1" });
    watches.handTo(next.watches);
    own.close();
    expect(next.asked).toEqual(["inf:browser:stop b1"]);
  });

  it("asks nothing when the window goes after the browser already ended another way", () => {
    const { asked, watches } = connection();
    const own = window();
    watches.launchedFrom(own, { ok: true, taskId: "b1" });
    // Its page crashed, or Settings ended it: the window's read finds it gone.
    watches.launchedRead(["b1"], null);
    own.close();
    expect(asked).toEqual([]);
  });

  it("keeps holding a browser its read still finds open", () => {
    const { asked, watches } = connection();
    const own = window();
    watches.launchedFrom(own, { ok: true, taskId: "b1" });
    watches.launchedRead(["b1"], { state: "open" });
    own.close();
    expect(asked).toEqual(["inf:browser:stop b1"]);
  });
});
