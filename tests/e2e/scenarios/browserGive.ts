import type { ScriptedCall } from "../../helpers/scriptedCalls";
import { browser, lookingAgain, toolAnswers } from "../browserScript";
import type { Scenario, ScenarioAnswer } from "../mockProvider";
import { calledTool, providerMessages, sinceLastUser } from "../providerRequest";

/**
 * Give to crewmate on a browser the captain opened (docs/task-browser.md,
 * "Giving a page to a crewmate"): the first mate starts the task the
 * captain's confirmation filed or turned into work, as their Start asks it,
 * and its crewmate reads the page it was given, either the page itself with
 * the bare command, or the clean address its brief or its wake names, and
 * reports what its browser answered, word for word.
 */

/** The captain's words when the page itself goes to a new crewmate. */
export const GIVE_SAME_WORDS = "Tell me when order 4471 ships.";
/** The captain's words when a clean page goes to a new crewmate. */
export const GIVE_CLEAN_WORDS = "Read the orders page and list what it shows.";
/** The captain's words when a clean page goes to an open task's crewmate. */
export const GIVE_WAKE_WORDS = "Check the order page again and say what changed.";
/** How each crewmate's report starts, before its browser's answer. */
export const MOCK_GIVE_SAME_REPORT = "The page I was given read:";
export const MOCK_GIVE_CLEAN_REPORT = "The clean page I opened read:";
export const MOCK_GIVE_WAKE_REPORT = "The page my wake named read:";

/** The first mate's answer to the captain's Start on a given page's task: start it now. */
function startGiven(body: string): ScenarioAnswer | undefined {
  const { user, results } = sinceLastUser(body);
  const [, task, words] = user.match(/the captain pressed Start on task (\S+) \S+ "([^"]*)"/) ?? [];
  if (!task || !words || ![GIVE_SAME_WORDS, GIVE_CLEAN_WORDS].includes(words)) return undefined;
  if (results.length) return { text: "Started it." };
  return { calls: [{ name: "update_task", args: { task, start_now: true } }] };
}

/** The address a clean page's brief or wake asks the crewmate to open. */
const addressIn = (words: string): string | undefined =>
  words.match(/open (http:\/\/127\.0\.0\.1:\d+\/\S*) with/i)?.[1];

/**
 * A crewmate's next call: its first browser command - the bare one for the
 * page it was given, or opening a clean page's address - then its report
 * quoting the first answer it read.
 */
function nextCall(answers: string[], lead: string, address?: string): ScriptedCall[] {
  if (answers.length === 0) return address === undefined ? [browser()] : [browser("open", address)];
  return [{ name: "report", args: { text: `${lead}\n${(answers[0] ?? "").slice(0, 3000)}` } }];
}

export const browserGiveJourney: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (!wantsStream) return undefined;
    if (isFirstmate) return startGiven(body);
    const { user, results, tail } = sinceLastUser(body);
    // An open task's crewmate woken with a clean page: this turn opens it and reports.
    if (user.includes(GIVE_WAKE_WORDS)) {
      if (calledTool(tail, "report")) return { text: "done" };
      const address = addressIn(user);
      if (!address) return undefined;
      const calls = lookingAgain(body, () => nextCall(results, MOCK_GIVE_WAKE_REPORT, address));
      return calls ? { calls } : { text: "done" };
    }
    const same = body.includes(GIVE_SAME_WORDS);
    if (!same && !body.includes(GIVE_CLEAN_WORDS)) return undefined;
    if (calledTool(body, "report")) return { text: "done" };
    const address = same ? undefined : addressIn(body);
    if (!same && !address) return undefined;
    const answers = toolAnswers(providerMessages(body));
    const lead = same ? MOCK_GIVE_SAME_REPORT : MOCK_GIVE_CLEAN_REPORT;
    const calls = lookingAgain(body, () => nextCall(answers, lead, address));
    return calls ? { calls } : { text: "done" };
  };
