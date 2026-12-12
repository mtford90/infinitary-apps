import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, flush, harness } from "../../../tests/helpers/taskBrowserStandIn";
import { type BrowserViewer, BrowserViews } from "./browserViews";
import { LAUNCH_GRACE_MS } from "./launchedBrowsers";
import { WebSignIns } from "./webSignIns";

/**
 * A window's view of a browser the captain opened (docs/task-browser.md, "A
 * browser you open"), over the real browsers and the stand-in host. The
 * captain's approved plan: Hide keeps the page running and stops its
 * pictures; the window's loss ends it.
 */

function viewer(): BrowserViewer & { seen: number; close: () => void } {
  const gone: (() => void)[] = [];
  const own = {
    seen: 0,
    show: () => {
      own.seen += 1;
    },
    onGone: (listener: () => void) => gone.push(listener),
    close: () => {
      for (const listener of gone.splice(0)) listener();
    },
  };
  return own;
}

async function opened() {
  const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
  const h = harness({ signIns, now: () => 1_000 });
  const views = new BrowserViews(() => h.browsers);
  const launch = await h.browsers.launch("b1");
  if (!launch.ok) throw new Error(launch.text);
  return { h, views, page: h.pages[0] as FakePage };
}

describe("the window that shows a browser the captain opened holds it", () => {
  it("keeps the page running without pictures after Hide, and ends it after the window goes", async () => {
    const { h, views, page } = await opened();
    const window = viewer();
    expect(views.watch(window, "b1")).toEqual({ watching: true });
    expect(page.watcher).toBeDefined();
    views.unwatch(window, "b1");
    expect(page.watcher).toBeUndefined();
    h.fire(LAUNCH_GRACE_MS);
    await flush();
    expect(h.ended).toEqual([]);
    expect(h.browsers.isOpen("b1")).toBe(true);
    window.close();
    await flush();
    expect(h.browsers.isOpen("b1")).toBe(true);
    h.fire(LAUNCH_GRACE_MS);
    await expect.poll(() => h.ended).toEqual(["b1"]);
    expect(h.browsers.isOpen("b1")).toBe(false);
  });

  it("stays while a second window that watched it lives", async () => {
    const { h, views } = await opened();
    const first = viewer();
    const second = viewer();
    views.watch(first, "b1");
    views.watch(second, "b1");
    first.close();
    h.fire(LAUNCH_GRACE_MS);
    await flush();
    expect(h.ended).toEqual([]);
    expect(h.browsers.isOpen("b1")).toBe(true);
    second.close();
    h.fire(LAUNCH_GRACE_MS);
    await expect.poll(() => h.ended).toEqual(["b1"]);
  });

  it("holds the next browser opened under the same task once the one before it ended", async () => {
    const { h, views } = await opened();
    const window = viewer();
    views.watch(window, "b1");
    expect(h.browsers.stopByCaptain("b1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["b1"]);
    const again = await h.browsers.launch("b1");
    if (!again.ok) throw new Error(again.text);
    views.watch(window, "b1");
    views.unwatch(window, "b1");
    h.fire(LAUNCH_GRACE_MS);
    await flush();
    expect(h.browsers.isOpen("b1")).toBe(true);
  });
});
