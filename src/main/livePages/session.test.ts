import { expect, it } from "vitest";
import {
  type SessionClearStep,
  sessionStandIn,
} from "../../../tests/helpers/electronSessionStandIn";
import { openLivePageSession } from "./session";

// Intent: INFI-68's plan gives each browser's live pages a sandboxed session of their own that
// asks the browser's policy about every request and is torn down with its last page; the review
// of INFI-81 asked that a policy that throws refuses, and that an ended session refuses everything
// before what its pages kept is cleared.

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
