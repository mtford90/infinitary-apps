import { z } from "zod";
import type { ActionLine } from "./actions";
import { type BotsList, botEditSchema, botIdSchema } from "./bots";
import { CARD_REPLY_MAX_CHARS } from "./cards";

/** The bots as the first mate reads them: each one's fields, its rules and what waits for the captain. */
function botsValue(current: unknown): Record<string, unknown> {
  const list = current as BotsList;
  return {
    bots: list.bots.map((bot) => ({
      id: bot.id,
      name: bot.name,
      purpose: bot.purpose,
      runbook: bot.runbook,
      memory: bot.memory,
      computer: bot.computer,
      computerName: bot.computerName,
      ...(bot.model ? { model: bot.model } : {}),
      status: bot.status,
      rules: bot.rules,
      needsYou: bot.needsYou.length,
    })),
  };
}

/** The catalog's Bots lines (docs/bots.md): the words are the Bots service's own. */
export const botLines = {
  "bot-edit": {
    fields: ["id", "name", "purpose", "runbook", "memory", "computer", "model", "rules"],
    area: "automation",
    tier: "asked",
    change: "inf:bots:edit",
    current: "inf:bots:list",
    value: botEditSchema,
    line: "Add a bot, or change one by id, when the captain asks: a bot is a standing agent with its own chat on one computer. A new one needs id (lowercase words joined by hyphens), name, purpose, runbook (the id of the runbook whose rules it follows), memory (its folder in the personal workspace, such as insights) and computer (a computer's id, or this-mac for your own); model, optional, is a model id its conversations run on, and null takes it off. rules is the ids of the automations whose runs go straight to this bot instead of to you; it replaces the list, and naming a rule takes it from any other bot. What you leave out stays.",
    toRequest: (v) => [v],
    readValue: (current) => botsValue(current),
    answers: (result) => ({ text: (result as { text: string }).text }),
    trailOf: (_args, result) => ({ text: (result as { text: string }).text }),
    done: (v) => String(v.text),
  },
  "bot-delete": {
    area: "automation",
    tier: "own-words",
    change: "inf:bots:delete",
    current: "inf:bots:list",
    value: z.strictObject({ id: botIdSchema }),
    // i18n-exempt: served to the first mate, a model, never shown
    line: "Remove a bot by id when the captain says so in their own words: its chat goes, its memory folder and runbook stay, its rules wake you again, and its open tasks stay as they are.",
    toRequest: (v) => [v.id],
    readValue: (current) => botsValue(current),
    answers: (result) => ({ text: (result as { text: string }).text }),
    trailOf: (_args, result) => ({ text: (result as { text: string }).text }),
    done: (v) => String(v.text),
  },
  "bot-message": {
    area: "automation",
    tier: "judgment",
    change: "inf:bots:message",
    current: "inf:bots:list",
    value: z.strictObject({
      bot: botIdSchema,
      text: z.string().trim().min(1).max(CARD_REPLY_MAX_CHARS),
    }),
    line: "Pass words on to a bot's chat: when the captain asks you to give something to a bot, or a report names another bot to hand something to. bot is its id and text the words, whole; the bot answers in its chat, where the captain reads it, and reports to you only when you must act.",
    toRequest: (v) => [{ bot: v.bot, text: v.text }],
    readValue: (current) => botsValue(current),
    answers: (result) => ({ text: (result as { text: string }).text }),
    // The captain's own words in a bot's chat are the chat's line, not the feed's.
    trailOf: (args, result) =>
      (args[0] as { from?: string }).from === "firstmate"
        ? { text: (result as { text: string }).text }
        : null,
    done: (v) => String(v.text),
  },
} as const satisfies Record<string, ActionLine>;
