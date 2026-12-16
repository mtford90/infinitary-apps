import {
  BROWSER_RETURNED_OPENING,
  CAPTAIN_WORDS_HEAD,
} from "../../../src/core/orchestrator/captainWakes";
import { BROWSER_SIGN_IN_STEP } from "../../../src/core/pi/cardTool";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import { browser, lookingAgain, MOCK_LEAVE_WAITING, toolAnswers } from "../browserScript";
import type { Scenario } from "../mockProvider";
import { answering, providerMessages, providerToolCalls } from "../providerRequest";

/**
 * A review the captain and one crewmate hold together beside the task's page
 * (docs/task-browser.md, "Reviewing together"; INFI-177's plan, part
 * pin-review-chat). A brief carrying this marker and a page this Mac serves
 * ("review the sign-up page together at http://127.0.0.1:PORT/") opens the
 * task's browser there and puts up one review card whose door reads Try it.
 * Each line the captain writes under it is a round: the crewmate revises that
 * same card with its picks so far, answering the line it read. One line asks
 * for a question on a card of its own, one asks the captain to sign in on the
 * page, and the card's Finish review choice ends the review with a report of
 * the final picks to the first mate.
 */
export const TASK_BROWSER_REVIEW_MARKER = "review the sign-up page together at ";
export const MOCK_REVIEW_CARD_ID = "review-sign-up";
export const MOCK_REVIEW_CARD_TITLE = "Review the sign-up page together";
export const MOCK_REVIEW_BUTTON = "Try it";
export const MOCK_REVIEW_FINISH = "Finish review";
export const MOCK_REVIEW_OPENED_REPORT = "I opened the sign-up page for us to review together.";
/** The captain's rounds, in the order the journey sends them; each is one pick. */
export const MOCK_REVIEW_ROUNDS = [
  "Make the heading say Join us.",
  "Make the Send button green.",
  "Actually, keep the Send button grey.",
] as const;
/** The round whose answer the stand-in keeps back until the journey lets it go. */
export const MOCK_REVIEW_HELD_ROUND = MOCK_REVIEW_ROUNDS[1];
/** The line asking for a separate decision, and the card that answers it. */
export const MOCK_REVIEW_RAISE = "Ask me about the footer on a card of its own.";
export const MOCK_REVIEW_RAISED_ID = "footer-question";
export const MOCK_REVIEW_RAISED_TITLE = "Should the footer show a contact address?";
export const MOCK_REVIEW_RAISED_ANSWER = "I put the footer question on a card of its own.";
/** The line asking the crewmate to have the captain sign in, and its request. */
export const MOCK_REVIEW_HANDOFF = "Check the page signed in as me.";
export const MOCK_REVIEW_HANDOFF_TITLE = "Sign in to the sign-up page";
export const MOCK_REVIEW_HANDOFF_ACTION = BROWSER_SIGN_IN_STEP;
export const MOCK_REVIEW_HANDOFF_ANSWER = "I asked you to sign in on a card of its own.";
export const MOCK_REVIEW_RETURNED_REPORT = "The captain returned my browser.";
/** What each revision's answer says, and how the final report opens. */
export const MOCK_REVIEW_ROUND_ANSWER = "I revised the card with that pick.";
export const MOCK_REVIEW_FINAL_REPORT = "The review is finished. Final picks:";

/** The picks the card lists after these rounds: each round's words, the latest last. */
export function reviewPicks(rounds: readonly string[]): string {
  return rounds.map((round, index) => `${index + 1}. ${round}`).join(" ");
}

function reviewCard(rounds: readonly string[], extra: Record<string, unknown>): ScriptedCall {
  const picks = rounds.length
    ? `<ol>${rounds.map((round) => `<li>${round}</li>`).join("")}</ol>`
    : "<p>No picks yet.</p>";
  return {
    name: "emit_card",
    args: {
      id: MOCK_REVIEW_CARD_ID,
      title: MOCK_REVIEW_CARD_TITLE,
      body:
        `<p>Round ${rounds.length}. Write under this card and I revise the page and this card.</p>` +
        `<h3>Picks so far</h3>${picks}`,
      actions: [
        { id: "drop-review", label: "Drop these changes", declines: true },
        { id: "finish-review", label: MOCK_REVIEW_FINISH, default: true },
      ],
      continues: true,
      browser_button: MOCK_REVIEW_BUTTON,
      ...extra,
    },
  };
}

/** A line the captain wrote under the review card, and the card's full id its wake names. */
type CaptainLine = { number: number | undefined; text: string; card: string | undefined };

/** The captain's lines under the review card, oldest first. */
function captainLines(body: string): CaptainLine[] {
  return providerMessages(body)
    .filter(
      (message) =>
        message.role === "user" &&
        message.text.includes(`Card "${MOCK_REVIEW_CARD_TITLE}" (`) &&
        message.text.includes(CAPTAIN_WORDS_HEAD),
    )
    .map((message) => ({
      number: answering(message.text).answers_message,
      text: message.text.slice(message.text.indexOf(CAPTAIN_WORDS_HEAD)),
      card: new RegExp(`Card "${MOCK_REVIEW_CARD_TITLE}" \\((\\S+)\\)`).exec(message.text)?.[1],
    }));
}

/** The crewmate's next calls, and whether the stand-in keeps them back until the journey lets them go. */
type Step = { calls: ScriptedCall[]; held?: true };

function reviewStep(body: string, url: string): Step | undefined {
  const messages = providerMessages(body);
  const calls = providerToolCalls(body);
  const answered = new Set(
    calls.map((call) => call.args.answers_message).filter((value) => value !== undefined),
  );
  const last = calls.at(-1);
  const report = (text: string): Step => ({ calls: [{ name: "report", args: { text } }] });
  if (calls.length === 0) return { calls: [browser("open", url)] };
  if (!calls.some((call) => call.name === "emit_card")) {
    return toolAnswers(messages).length > 0 ? { calls: [reviewCard([], {})] } : undefined;
  }
  const lines = captainLines(body);
  const pending = lines.find((line) => line.number !== undefined && !answered.has(line.number));
  if (pending) {
    const named = { answers_message: pending.number };
    // A reply names the card by the full id its wake gives, not the id the crewmate chose.
    const cardId = pending.card;
    if (cardId === undefined) return undefined;
    const rounds = lines
      .filter((line) => line.number !== undefined && line.number <= (pending.number ?? 0))
      .flatMap((line) => MOCK_REVIEW_ROUNDS.filter((round) => line.text.includes(round)));
    if (pending.text.includes(MOCK_REVIEW_RAISE)) {
      return {
        calls: [
          {
            name: "reply",
            args: { card_id: cardId, text: MOCK_REVIEW_RAISED_ANSWER, ...named },
          },
          {
            name: "emit_card",
            args: {
              id: MOCK_REVIEW_RAISED_ID,
              title: MOCK_REVIEW_RAISED_TITLE,
              body: "<p>The footer has no contact address now. Should it show one?</p>",
              actions: [
                { id: "no-address", label: "Leave it out" },
                { id: "address", label: "Show the address", default: true },
              ],
            },
          },
        ],
      };
    }
    if (pending.text.includes(MOCK_REVIEW_HANDOFF)) {
      return {
        calls: [
          {
            name: "reply",
            args: { card_id: cardId, text: MOCK_REVIEW_HANDOFF_ANSWER, ...named },
          },
          {
            name: "emit_card",
            args: {
              id: "sign-in-for-review",
              title: MOCK_REVIEW_HANDOFF_TITLE,
              body: "<p>The sign-up page needs your sign-in before I can check it as you.</p>",
              browser_handoff: {
                site: new URL(url).host,
                reason: "The page needs your sign-in",
                after: "check the page signed in as you",
              },
              actions: [
                { id: "leave", label: MOCK_LEAVE_WAITING },
                {
                  id: "sign-in",
                  label: MOCK_REVIEW_HANDOFF_ACTION,
                  default: true,
                  effect: { kind: "open", target: "browser" },
                },
              ],
            },
          },
        ],
      };
    }
    const calls = [reviewCard(rounds, { reply: MOCK_REVIEW_ROUND_ANSWER, ...named })];
    return pending.text.includes(MOCK_REVIEW_HELD_ROUND) ? { calls, held: true } : { calls };
  }
  const finished = messages.some(
    (message) =>
      message.role === "user" &&
      message.text.startsWith(`Card "${MOCK_REVIEW_CARD_TITLE}"`) &&
      message.text.includes(`"${MOCK_REVIEW_FINISH}"`),
  );
  if (
    finished &&
    !calls.some((call) => String(call.args.text).startsWith(MOCK_REVIEW_FINAL_REPORT))
  ) {
    const rounds = lines.flatMap((line) =>
      MOCK_REVIEW_ROUNDS.filter((round) => line.text.includes(round)),
    );
    return report(`${MOCK_REVIEW_FINAL_REPORT} ${reviewPicks(rounds)}`);
  }
  const returned = messages.some(
    (message) => message.role === "user" && message.text.includes(BROWSER_RETURNED_OPENING),
  );
  if (returned && !calls.some((call) => call.args.text === MOCK_REVIEW_RETURNED_REPORT))
    return report(MOCK_REVIEW_RETURNED_REPORT);
  if (last?.name !== "report") {
    return report(lines.length === 0 ? MOCK_REVIEW_OPENED_REPORT : MOCK_REVIEW_ROUND_ANSWER);
  }
  return undefined;
}

/** The crewmate that reviews a page together with the captain, for the journey whose brief names it. */
export const browserReview: Scenario = () => {
  return ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream) return undefined;
    const ask = body.match(/review the sign-up page together at (http:\/\/127\.0\.0\.1:\d+\/)/);
    if (!ask) return undefined;
    const url = ask[1] as string;
    let held = false;
    const calls = lookingAgain(body, (request) => {
      const next = reviewStep(request, url);
      held = next?.held === true;
      return next?.calls;
    });
    if (calls && held) return { threadHeld: calls };
    return calls ? { calls } : { text: "done" };
  };
};
