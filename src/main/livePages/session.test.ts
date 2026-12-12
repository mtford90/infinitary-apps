import { queryObjects } from "node:v8";
import { expect, it, vi } from "vitest";
import {
  type SessionClearStep,
  sessionStandIn,
} from "../../../tests/helpers/electronSessionStandIn";
import { openLivePageSession, WORKERS_STOP_WITHIN_MS } from "./session";

// Intent: INFI-68's plan gives each browser's live pages a sandboxed session of their own that
// asks the browser's policy about every request and is torn down with its last page; the review
// of INFI-81 asked that a policy that throws refuses, and that an ended session refuses everything
// before what its pages kept is cleared; its second review asked that an ended session let go of
// its browser's policy, since Electron keeps the session for the program's life, and that a
// service worker the session ran be gone once it ended.

const page = { url: "https://example.com/", resourceType: "mainFrame" };

function opened(
  policy: Parameters<typeof openLivePageSession>[1],
  options: Parameters<typeof sessionStandIn>[1] = {},
) {
  let standIn: ReturnType<typeof sessionStandIn> | null = null;
  const session = openLivePageSession((partition) => {
    standIn = sessionStandIn(partition, options);
    return standIn.session;
  }, policy);
  if (!standIn) throw new Error("the session asked for no partition");
  return { session, standIn: standIn as ReturnType<typeof sessionStandIn> };
}

it("refuses a request when the browser's policy throws", () => {
  const { session, standIn } = opened(() => {
    throw new Error("the policy's site list is gone");
  });
  expect(standIn.refuses(page)).toBe(true);
  expect(session.allow({ url: page.url, topLevel: true })).toBe(false);
});

it("refuses everything once it ends, before it closes connections and clears what the pages kept", async () => {
  const heldBack: Partial<Record<SessionClearStep, boolean>> = {};
  const { session, standIn } = opened(() => true, {
    onStep: (step) => {
      heldBack[step] = standIn.refuses(page);
    },
  });
  expect(standIn.refuses(page)).toBe(false);
  expect(await session.end()).toEqual([]);
  expect(standIn.steps).toEqual([
    "closeAllConnections",
    "clearStorageData",
    "clearCache",
    "clearAuthCache",
  ]);
  expect(heldBack).toEqual({
    closeAllConnections: true,
    clearStorageData: true,
    clearCache: true,
    clearAuthCache: true,
  });
  expect(standIn.refuses(page)).toBe(true);
});

it("names each step it could not clear and still takes the rest, once", async () => {
  const { session, standIn } = opened(() => true, {
    fails: { clearStorageData: new Error("Failed to clear storage data") },
  });
  const ending = session.end();
  expect(session.end()).toBe(ending);
  expect(await ending).toEqual(["site data: Failed to clear storage data"]);
  expect(standIn.steps).toEqual([
    "closeAllConnections",
    "clearStorageData",
    "clearCache",
    "clearAuthCache",
  ]);
});

it("lets go of its browser's policy once it ends, while Electron still keeps the session", async () => {
  /** A browser's policy, and what it reaches, as one object the heap can count. */
  class BrowserSites {
    readonly hosts = ["example.com"];
    readonly allow = ({ url }: { url: string }) => this.hosts.includes(new URL(url).hostname);
  }
  const kept = sessionStandIn("fm-live-page-kept");
  let sites: BrowserSites | null = new BrowserSites();
  const session = openLivePageSession(() => kept.session, sites.allow);
  sites = null;
  // queryObjects counts what is still reachable after a full garbage collection.
  expect(queryObjects(BrowserSites, { format: "count" })).toBe(1);

  await session.end();

  expect(queryObjects(BrowserSites, { format: "count" })).toBe(0);
  expect(kept.refuses(page)).toBe(true);
});

it("answers its end only once each service worker it ran has stopped", async () => {
  const { session, standIn } = opened(() => true, { running: [7, 9] });
  let answered: string[] | null = null;
  const ending = session.end().then((problems) => {
    answered = problems;
  });
  await vi.waitFor(() => expect(standIn.statusListeners()).toBe(1));
  standIn.stopWorker(7);
  await new Promise((resolve) => setImmediate(resolve));
  expect(answered).toBeNull();
  standIn.stopWorker(9);
  await ending;
  expect(answered).toEqual([]);
  expect(standIn.statusListeners()).toBe(0);
});

it("names the service workers still running once their time passed, as a debugger keeps one", async () => {
  vi.useFakeTimers();
  try {
    const { session, standIn } = opened(() => true, { running: [7] });
    const ending = session.end();
    await vi.advanceTimersByTimeAsync(WORKERS_STOP_WITHIN_MS);
    expect(await ending).toEqual(["service workers: 1 still running"]);
    expect(standIn.statusListeners()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
