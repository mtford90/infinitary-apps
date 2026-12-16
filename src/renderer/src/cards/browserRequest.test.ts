import type { Card } from "@shared/cards";
import { describe, expect, it } from "vitest";
import { card, DECIDE } from "../app/storeTestKit";
import {
  arrivedInBrowser,
  columnTargets,
  columnTo,
  dockedCardOf,
  dockedRequestShown,
} from "./browserRequest";

/**
 * The docked request leads with its steps: the captain chose to leave its
 * "You asked" line off, since the column's room after a reply held only the
 * title and that line (INF-4587).
 */
describe("dockedRequestShown", () => {
  it("draws the crewmate's words without the You asked line or its choices", () => {
    const request = card({
      id: "sign-in",
      status: "ready",
      body: "<ol><li>Choose Team.</li></ol>",
      asked: { kind: "asked", text: "sign in to the account page", at: 1 },
    });
    const shown = dockedRequestShown(request);
    expect(shown.asked).toBeUndefined();
    expect(shown.actions).toEqual([]);
    expect(shown.body).toBe(request.body);
  });
});

const door = (overrides: Partial<Card> = {}): Card =>
  card({
    id: "try",
    status: "ready",
    actions: DECIDE,
    author: "crewmate",
    taskId: "t1",
    attachment: { kind: "browser", label: "Try it", taskId: "t1", session: "run-1", generation: 2 },
    ...overrides,
  });
const request = card({
  id: "ask",
  status: "ready",
  actions: DECIDE,
  author: "crewmate",
  taskId: "t1",
  attachment: {
    kind: "browser",
    label: "Open browser",
    taskId: "t1",
    session: "run-1",
    generation: 2,
    handoff: true,
  },
});
const raised = card({ id: "changed", status: "ready", author: "crewmate", taskId: "t1" });
/** Its crewmate ended it: it no longer docks. */
const ENDED: NonNullable<Card["ended"]> = {
  by: "crewmate",
  at: 3,
  line: "Its crewmate ended this card.",
};
const fromDoor = { cardId: "try", session: "run-1", generation: 2 };

/**
 * INF-4578's direction A, piece 3: a card that opens the browser through its
 * own button docks beside the page, and so does a card the task raises
 * while the Browser tab is shown.
 */
describe("dockedCardOf", () => {
  it("docks the card whose own browser button opened the view, and a project page's door too", () => {
    expect(dockedCardOf([door()], { browserTaskId: "t1", browserFrom: fromDoor })).toEqual({
      card: door(),
      request: false,
    });
    const play = door({
      attachment: { kind: "page", label: "Play", taskId: "t1", path: "index.html" },
    });
    expect(
      dockedCardOf([play], { browserTaskId: "t1", browserFrom: { cardId: "try" } })?.card,
    ).toBe(play);
  });

  // INFI-93's plan, part 1: Show Browser from any open crewmate card about
  // the task docks that card, though it has no door.
  it("docks a crewmate's card with no door that Show Browser opened the view from, and no other author's", () => {
    expect(
      dockedCardOf([raised], { browserTaskId: "t1", browserFrom: { cardId: "changed" } }),
    ).toEqual({ card: raised, request: false });
    const firstmates = card({ id: "changed", status: "ready", author: "firstmate", taskId: "t1" });
    expect(
      dockedCardOf([firstmates], { browserTaskId: "t1", browserFrom: { cardId: "changed" } }),
    ).toBeUndefined();
    const another = card({ id: "changed", status: "ready", author: "crewmate", taskId: "t2" });
    expect(
      dockedCardOf([another], { browserTaskId: "t1", browserFrom: { cardId: "changed" } }),
    ).toBeUndefined();
  });

  it("docks the newest card raised while the view showed over the door, and the door once it is gone", () => {
    const entry = { browserTaskId: "t1", browserFrom: fromDoor, browserArrived: "changed" };
    expect(dockedCardOf([door(), raised], entry)?.card).toBe(raised);
    const ended: Card = { ...raised, ended: ENDED };
    expect(dockedCardOf([door(), ended], entry)?.card.id).toBe("try");
  });

  it("keeps a request's own rule and docks nothing for a card of another task or one that ended", () => {
    expect(
      dockedCardOf([request, raised], {
        browserTaskId: "t1",
        browserFrom: { cardId: "ask", session: "run-1", generation: 2 },
        browserArrived: "changed",
      }),
    ).toEqual({ card: request, request: true });
    // A request naming an older browser docks nothing, as before.
    expect(
      dockedCardOf([request], {
        browserTaskId: "t1",
        browserFrom: { cardId: "ask", session: "run-1", generation: 1 },
      }),
    ).toBeUndefined();
    // From the record, the task's open request docks.
    expect(dockedCardOf([request], { browserTaskId: "t1" })).toEqual({
      card: request,
      request: true,
    });
    expect(dockedCardOf([door()], { browserTaskId: "t2", browserFrom: fromDoor })).toBeUndefined();
    const closed = door({ ended: ENDED });
    expect(dockedCardOf([closed], { browserTaskId: "t1", browserFrom: fromDoor })).toBeUndefined();
  });
});

/**
 * INFI-177's plan, part pin-review-chat: Review together keeps the card under
 * review beside its task's page across rounds; a card the task raises meanwhile
 * waits on the stack, a request still docks by its own rule, and the review
 * comes back once that request is done.
 */
describe("Review together", () => {
  const reviews = { t1: "try" };
  const footer = card({
    id: "footer",
    status: "ready",
    author: "crewmate",
    taskId: "t1",
    createdAt: 5,
  });

  it("keeps the reviewed card docked over a card raised while the view showed", () => {
    const entry = { browserTaskId: "t1", browserFrom: fromDoor, browserArrived: "footer" };
    expect(dockedCardOf([door(), footer], entry)?.card.id).toBe("footer");
    expect(dockedCardOf([door(), footer], entry, reviews)).toEqual({
      card: door(),
      request: false,
    });
    // Opened from the record rather than its door, the review still docks.
    expect(dockedCardOf([door(), footer], { browserTaskId: "t1" }, reviews)?.card.id).toBe("try");
  });

  it("lets only the reviewed card arrive beside the page", () => {
    expect(arrivedInBrowser([door(), footer], "t1", ["footer"])?.id).toBe("footer");
    expect(arrivedInBrowser([door(), footer], "t1", ["footer"], reviews)).toBeUndefined();
    expect(arrivedInBrowser([door(), footer], "t1", ["try", "footer"], reviews)?.id).toBe("try");
  });

  it("docks a request opened from its own door, and the review again once it ends", () => {
    const entry = {
      browserTaskId: "t1",
      browserFrom: { cardId: "ask", session: "run-1", generation: 2 },
    };
    expect(dockedCardOf([door(), request], entry, reviews)).toEqual({
      card: request,
      request: true,
    });
    const done: Card = { ...request, ended: ENDED };
    expect(dockedCardOf([door(), done], entry, reviews)).toEqual({
      card: door(),
      request: false,
    });
  });

  it("forgets a reviewed card that ended, another task's card or a request", () => {
    const entry = { browserTaskId: "t1", browserFrom: fromDoor, browserArrived: "footer" };
    expect(dockedCardOf([door({ ended: ENDED }), footer], entry, reviews)?.card.id).toBe("footer");
    expect(dockedCardOf([door(), footer, request], entry, { t1: "ask" })?.card.id).toBe("footer");
    expect(dockedCardOf([door(), footer], entry, { t2: "try" })?.card.id).toBe("footer");
  });
});

/**
 * INFI-93's plan, part 1: the column beside a task's page writes To this card, the
 * Crewmate tab's lane or the first mate. It opens on This card while a card is
 * docked, and on Crewmate otherwise; the captain's own browser has no crewmate,
 * so only a docked card gets a column there.
 */
describe("the column's To", () => {
  it("offers This card only with a docked card, and the crewmate and first mate only on a task's browser", () => {
    expect(columnTargets(true, false)).toEqual(["card", "crewmate", "firstmate"]);
    expect(columnTargets(false, false)).toEqual(["crewmate", "firstmate"]);
    expect(columnTargets(true, true)).toEqual(["card"]);
    expect(columnTargets(false, true)).toEqual([]);
  });

  it("opens on This card with a card docked, else on Crewmate", () => {
    expect(columnTo(["card", "crewmate", "firstmate"], undefined, "try")).toBe("card");
    expect(columnTo(["crewmate", "firstmate"], undefined, undefined)).toBe("crewmate");
    expect(columnTo([], undefined, undefined)).toBeUndefined();
  });

  it("keeps the captain's pick while the same card is docked, and opens on This card for a card docked since", () => {
    const all = ["card", "crewmate", "firstmate"] as const;
    expect(columnTo([...all], { to: "firstmate", cardId: "try" }, "try")).toBe("firstmate");
    expect(columnTo([...all], { to: "firstmate", cardId: "try" }, "changed")).toBe("card");
    expect(columnTo(["crewmate", "firstmate"], { to: "firstmate", cardId: null }, undefined)).toBe(
      "firstmate",
    );
    // A pick the column no longer offers falls back to its first target.
    expect(columnTo(["card"], { to: "firstmate", cardId: "try" }, "try")).toBe("card");
  });
});
