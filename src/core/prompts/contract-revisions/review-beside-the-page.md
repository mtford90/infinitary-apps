# A reply under a card whose door opens the task's browser keeps the review on that card

INFI-177's approved plan, part pin-review-chat (INFI-178), lets the captain keep one crewmate card beside its task's page across rounds of review (Review together, `docs/task-browser.md`, "Reviewing together").
A card raised for each round would wait apart from the page, so the crewmate needs to keep the conversation on the card the captain reads there.

A crewmate's thread-reply wake for its own card whose browser door opens the task's browser, and that is not a request to take over the browser, adds one paragraph (`browserDoor`, `threadBrowserReview` in `src/core/orchestrator/captainWakes.ts`): the captain may read the card beside the page and write from there; for each next version, revise the card under its id with one current summary of what they picked and why, rather than raising a new card; mark every version continuing, so the captain's finishing choice wakes the crewmate instead of closing its task; and when they finish with a choice on the card, report the final version, its files, how to see it again, the evidence, open questions and cleanup before closing anything, showing the card again under its id if that report is refused.
Its one home is that wake.
A reply while the captain holds the browser keeps its own `browserHeld` line instead.

The words reach a turn only for such a reply, so the fixed context does not grow, and no prompt or tool description changes.
