import { z } from "zod";
import { CARD_REPLY_MAX_CHARS } from "./cards";

/**
 * Bots (docs/bots.md): standing agents the captain keeps, each a name, a
 * purpose, one runbook for its rules, one memory folder in the personal
 * workspace, the computer it lives on and an optional model. The shapes
 * the core's `Bots` answers its channels with, and the panel reads.
 */

/** A bot's id: lowercase words joined by hyphens, as its memory folder and chat file are named. */
export const botIdSchema = z
  .string()
  .trim()
  // i18n-exempt: a refusal served to the first mate's tool
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "a bot's id is lowercase letters, digits and hyphens");

/**
 * A memory folder, relative to the personal workspace: plain names joined by
 * `/`, never `..` or a leading dot, so a bot's memory stays inside the
 * workspace and outside the app's own dotfiles.
 */
const botMemorySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(
    (path) => path.split("/").every((part) => /^[A-Za-z0-9_][A-Za-z0-9._ -]{0,79}$/.test(part)),
    // i18n-exempt: a refusal served to the first mate's tool
    "a memory folder is a folder in the personal workspace, such as insights",
  );

/** The computer a bot lives on: a computer's id, or `this-mac` for the first mate's own. */
const botComputerSchema = z.string().trim().min(1).max(64);

export const botSchema = z.strictObject({
  id: botIdSchema,
  name: z.string().trim().min(1).max(60),
  purpose: z.string().trim().min(1).max(400),
  /** The runbook whose rules it follows, by its id. */
  runbook: z.string().trim().min(1).max(80),
  memory: botMemorySchema,
  computer: botComputerSchema,
  /** A model id its conversations run on; absent, the app's routing picks. */
  model: z.string().trim().min(1).max(120).optional(),
});
export type Bot = z.infer<typeof botSchema>;

/** Who wrote a line of a bot's chat: the captain, the first mate, the bot, or a rule's run. */
const botChatFromSchema = z.enum(["captain", "firstmate", "bot", "rule"]);
export type BotChatFrom = z.infer<typeof botChatFromSchema>;

export const botChatEntrySchema = z.object({
  at: z.number(),
  from: botChatFromSchema,
  text: z.string(),
  /** The task whose report or run this line is, by its key. */
  task: z.string().optional(),
  /** The rule whose run this line is about, by its name. */
  rule: z.string().optional(),
});
export type BotChatEntry = z.infer<typeof botChatEntrySchema>;

/** idle: nothing running; working: a turn or a run is under way; waiting: a card waits for the captain. */
const botStatusSchema = z.enum(["idle", "working", "waiting"]);
export type BotStatus = z.infer<typeof botStatusSchema>;

/** A card of a bot's that waits for the captain, with the task that keeps it. */
const botNeedSchema = z.object({
  cardId: z.string(),
  taskId: z.string(),
  title: z.string(),
});

const botViewSchema = botSchema.extend({
  computerName: z.string(),
  status: botStatusSchema,
  needsYou: z.array(botNeedSchema),
  /** Its rules, by id and name: the Automation rules whose runs go to it. */
  rules: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type BotView = z.infer<typeof botViewSchema>;

export const botsListSchema = z.object({ bots: z.array(botViewSchema) });
export type BotsList = z.infer<typeof botsListSchema>;

/** One file of a bot's memory folder, by its path inside the folder. */
const botMemoryFileSchema = z.object({ path: z.string(), bytes: z.number() });

export const botPageSchema = z.object({
  bot: botViewSchema,
  /** The newest lines of its chat, oldest first. */
  chat: z.array(botChatEntrySchema),
  memory: z.object({
    /** missing: the folder is not in the personal workspace yet. */
    state: z.enum(["ready", "missing"]),
    files: z.array(botMemoryFileSchema),
    /** The file the page asked for, as text, cut past `BOT_MEMORY_SHOWN_BYTES`. */
    file: z.object({ path: z.string(), text: z.string(), cut: z.boolean() }).optional(),
  }),
});
export type BotPage = z.infer<typeof botPageSchema>;

export const botPageArgsSchema = z.object({
  id: botIdSchema,
  file: z.string().max(400).optional(),
});

/** Add a bot, or change one: what an edit leaves out stays; `model: null` takes it off. */
export const botEditSchema = z.strictObject({
  id: botIdSchema,
  name: z.string().trim().min(1).max(60).optional(),
  purpose: z.string().trim().min(1).max(400).optional(),
  runbook: z.string().trim().min(1).max(80).optional(),
  memory: botMemorySchema.optional(),
  computer: botComputerSchema.optional(),
  model: z.string().trim().min(1).max(120).nullable().optional(),
  /** The Automation rules whose runs go to this bot, by id; it replaces the list. */
  rules: z.array(z.string().trim().min(1).max(64)).max(40).optional(),
});
export type BotEdit = z.infer<typeof botEditSchema>;

/** Words for a bot's chat. `from` is set by who asked, never by the request (`botMessageFrom`). */
export const botMessageSchema = z.strictObject({
  bot: botIdSchema,
  text: z.string().trim().min(1).max(CARD_REPLY_MAX_CHARS),
  from: z.enum(["captain", "firstmate"]).optional(),
});
export type BotMessage = z.infer<typeof botMessageSchema>;

export const botResultSchema = z.object({ text: z.string() });

/** The most of one memory file the page shows. */
export const BOT_MEMORY_SHOWN_BYTES = 64 * 1024;
/** The newest chat lines a page carries. */
export const BOT_CHAT_SHOWN = 200;
