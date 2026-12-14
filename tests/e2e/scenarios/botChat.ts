import type { Scenario } from "../mockProvider";

/**
 * A bot's chat (docs/bots.md, "A bot's chat"): its crewmate answers each of
 * the captain's words with a report. The second answer comes only when the
 * request also holds the first words, so it proves the second message went
 * into the same standing conversation.
 */
export const BOT_FIRST_WORDS = "Which lesson lost the most learners this week?";
export const BOT_FIRST_ANSWER =
  "The fractions quiz: eleven learners stopped at its third question.";
export const BOT_SECOND_WORDS = "Does the Welsh lesson show the same?";
export const BOT_SECOND_ANSWER = "No. The Welsh lesson kept every learner who started it.";

export const botChat: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (isFirstmate || !wantsStream) return undefined;
    if (latestUserTail.includes(BOT_SECOND_WORDS) && body.includes(BOT_FIRST_WORDS))
      return hasToolResults
        ? { text: "done" }
        : { calls: [{ name: "report", args: { text: BOT_SECOND_ANSWER } }] };
    if (latestUserTail.includes(BOT_FIRST_WORDS))
      return hasToolResults
        ? { text: "done" }
        : { calls: [{ name: "report", args: { text: BOT_FIRST_ANSWER } }] };
    return undefined;
  };
