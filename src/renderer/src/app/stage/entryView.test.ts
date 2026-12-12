import { describe, expect, it } from "vitest";
import { WIDE_CARD_ROOM } from "../../cards/cardGeometry";
import { stackOf } from "../stack";
import { card } from "../storeTestKit";
import { entryView, type ViewFacts } from "./entryView";

/** A task's Browser tab as the stack holds it, opened from its record. */
const browserEntry = () => {
  const [entry] = stackOf({ cards: [], heldBackCardIds: [], records: [{ browserTaskId: "t1" }] });
  if (!entry) throw new Error("The stack holds no browser entry");
  return entry;
};

const facts = (windowWidth: number, choice?: "open" | "folded"): ViewFacts => ({
  layout: { windowWidth, left: 0, right: 0, railsWidth: 0 },
  threads: {},
  closedThreadIds: [],
  cardDrags: {},
  defaultCardSize: "usual",
  cards: [],
  ...(choice ? { requestColumns: { "browser:t1": choice } } : {}),
});

/**
 * INFI-93's plan, part 1: the Crewmate column beside a task's page opens by
 * default wherever the page keeps 720 px, and the captain's Command-backslash
 * choice still folds it.
 */
describe("the Crewmate column beside a task's page", () => {
  it("opens by default where the page keeps 720 px, and folds where it would not", () => {
    const wide = entryView(browserEntry(), null, facts(1440));
    expect(wide).toMatchObject({ crewColumn: true, collapsed: false, home: "beside" });
    expect(wide.card).toBeGreaterThanOrEqual(WIDE_CARD_ROOM);
    expect(wide.thread).toBeGreaterThan(0);
    const narrow = entryView(browserEntry(), null, facts(960));
    expect(narrow).toMatchObject({ crewColumn: true, collapsed: true, home: "none", thread: 0 });
  });

  it("keeps the captain's folded choice where it would open, and their open choice where it would fold", () => {
    expect(entryView(browserEntry(), null, facts(1440, "folded"))).toMatchObject({
      collapsed: true,
      thread: 0,
    });
    expect(entryView(browserEntry(), null, facts(960, "open"))).toMatchObject({
      collapsed: false,
      home: "beside",
    });
  });

  it("docks a crewmate's card Show Browser came from in place of the Crewmate column", () => {
    const shown = card({ id: "c1", status: "ready", author: "crewmate", taskId: "t1" });
    const [entry] = stackOf({
      cards: [],
      heldBackCardIds: [],
      records: [{ browserTaskId: "t1", from: { cardId: "c1" } }],
    });
    if (!entry) throw new Error("The stack holds no browser entry");
    const view = entryView(entry, null, { ...facts(1440), cards: [shown] });
    expect(view.request).toEqual({ cardId: "c1", open: true });
    expect(view.crewColumn).toBeUndefined();
  });
});
