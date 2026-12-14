/**
 * A bot's chat as its page reads it (docs/bots.md, "Memory"): the newest
 * lines, read from the end of `chat.jsonl`, so an old bot's long chat costs
 * only what the page shows (review finding on the Bots change: the page
 * read the whole file to show its last lines).
 */

import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { BotStore } from "./botStore";

/** A Welsh learner's line, its two-byte letters landing on every side of a read step. */
const lineOf = (n: number) =>
  `Dysgwr ${n} stopiodd wrth gwestiwn ${n % 7} o'r cwis ffracsiynau; ŵyr a ŷd ${"·".repeat(n % 97)}`;

describe("a bot's chat", () => {
  it("answers the newest lines whole, oldest first, from a chat far longer than one read step", () => {
    const store = new BotStore(scratchDir("infinitary-bot-chat-"));
    const at = Date.UTC(2026, 11, 14, 9, 0);
    for (let n = 0; n < 3_000; n += 1)
      store.append("insights", { from: n % 2 ? "bot" : "captain", text: lineOf(n) }, at + n);
    // One line longer than a read step, then the newest few.
    store.append("insights", { from: "bot", text: "ŵ".repeat(70_000) }, at + 3_000);
    for (let n = 3_001; n < 3_006; n += 1)
      store.append("insights", { from: "captain", text: lineOf(n) }, at + n);

    const shown = store.chat("insights", 200);
    expect(shown).toHaveLength(200);
    expect(shown.at(-1)).toEqual({ at: at + 3_005, from: "captain", text: lineOf(3_005) });
    expect(shown.at(-6)).toEqual({ at: at + 3_000, from: "bot", text: "ŵ".repeat(70_000) });
    expect(shown[0]).toEqual({ at: at + 2_806, from: "captain", text: lineOf(2_806) });
    expect(shown.map((line) => line.at)).toEqual(
      Array.from({ length: 200 }, (_, n) => at + 2_806 + n),
    );
  });

  it("answers every line of a chat shorter than the lines asked for, and none for a bot with no chat", () => {
    const store = new BotStore(scratchDir("infinitary-bot-chat-"));
    store.append("insights", { from: "captain", text: "What changed this week?" }, 1);
    store.append("insights", { from: "bot", text: "Nothing new." }, 2);
    expect(store.chat("insights", 200).map((line) => line.text)).toEqual([
      "What changed this week?",
      "Nothing new.",
    ]);
    expect(store.chat("releases", 200)).toEqual([]);
  });
});
