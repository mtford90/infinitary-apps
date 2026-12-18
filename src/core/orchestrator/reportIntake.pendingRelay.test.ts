import { expect, it } from "vitest";
import { askedOn } from "../../../tests/helpers/crewHarness";
import { fakeClockEachTest, setup, tick, toolsOf } from "../../../tests/helpers/firstmateHarness";

fakeClockEachTest();

// A wording request made before answering a card reply was lost when the
// crewmate reported its wait on that same card later in the turn.
it("delivers a held request to the first mate alongside the later captain wait", async () => {
  const { supervisor, crewSpecs, crewSessions, session, tasks } = setup({});
  const { taskId, started } = await supervisor.intake.commission({
    title: "Choose a label for saving a phrase",
    intent: {
      goal: "Choose a short label for saving a phrase",
      userWords: "Can we shorten the label?",
    },
  });
  await started;
  const crew = crewSessions[0];
  const callbacks = crewSpecs[0]?.callbacks;
  const report = toolsOf(crewSpecs).get("report");
  if (!crew || !callbacks?.onCard || !callbacks.onReply || !report)
    throw new Error("Missing crew tools");
  await callbacks.onCard({
    title: "Use Save for a phrase?",
    body: "<p>Save fits on one line. Save phrase names what you keep.</p>",
    actions: [
      { id: "save", label: "Save", default: true },
      { id: "keep", label: "Save phrase" },
    ],
  });
  const endTurn = async () => {
    crew.emit({ type: "turn_end", taskId });
    crew.settle();
    await tick();
  };
  await report.execute("choice", {
    text: "The two labels are on the card.",
    summary: "Two labels fit.",
  });
  await endTurn();
  const cardId = supervisor.cards.openCardsFor(taskId)[0]?.id;
  if (!cardId) throw new Error("Missing label choice");
  const reply = "Could another writer check the wording first?";
  supervisor.cardActions.replyToCard(cardId, reply);
  await tick();
  const request = "Start a wording review for the save label";
  expect(supervisor.cards.threadAwaitingAuthor(taskId)).toBe(true);
  await report.execute("review", {
    text: "The captain wants a second writer to check the labels.",
    summary: "A second writer needs to check the labels.",
    needs_firstmate: request,
    captain_words_from: cardId,
  });
  const answersMessage = askedOn(supervisor, cardId);
  await callbacks.onReply({
    cardId,
    answersMessage,
    text: "The first mate can bring in another writer before you choose.",
  });
  const wait = { reason: "Choose the final label", card_id: cardId };
  await report.execute("wait", {
    text: "The label choice is still open.",
    summary: "Waiting for a label.",
    waiting_on_captain: wait,
  });
  await endTurn();
  expect(session.prompts.filter((prompt) => prompt.includes(request))).toHaveLength(1);
  expect(tasks.get(taskId)?.delivery?.captainWait).toMatchObject({ cardId, reason: wait.reason });
  expect(tasks.timeline(taskId).findLast((event) => event.kind === "report")?.data).toMatchObject({
    needsFirstmate: request,
    captainWords: { from: cardId, text: reply, line: answersMessage },
  });
});
