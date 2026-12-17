import {
  appendFileSync,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  BOT_CHAT_SHOWN,
  type BotChatEntry,
  type BotChatFrom,
  botChatEntrySchema,
  botSchema,
} from "@shared/bots";
import { z } from "zod";

/**
 * One of a bot's tasks as it was briefed: the memory folder its report's
 * files go to, and the runbook and skills its brief names, which its
 * session must still be served when it opens (`Bots.checkServed`).
 */
const briefedSchema = z.object({
  task: z.string(),
  memory: z.string(),
  runbook: z.string(),
  skills: z.array(z.string()),
});

/** One run a rule started for a bot, while its task is open. */
const keptRunSchema = briefedSchema.extend({ rule: z.string() });

/** Words the bot's chat holds until its conversation can take them (`Bots.deliverWaiting`). */
const waitingSchema = z.object({
  /** Which words these are, so a delivery takes out only what it told. */
  id: z.string(),
  at: z.number(),
  from: z.enum(["captain", "firstmate"]),
  text: z.string(),
});

const keptBotSchema = botSchema.extend({
  createdAt: z.number(),
  hooks: z.array(z.object({ rule: z.string(), address: z.uuid() })).optional(),
  /** Its standing conversation, once the first words started it. */
  chat: briefedSchema.optional(),
  /**
   * Chats a change of its settings replaced: still the bot's until each
   * has answered what it already took and closes (`Bots.retire`).
   */
  retiring: z.array(briefedSchema).default([]),
  /** The Automation rules whose runs go to it, by id. */
  rules: z.array(z.string()).default([]),
  runs: z.array(keptRunSchema).default([]),
  waiting: z.array(waitingSchema).default([]),
});
export type KeptBot = z.infer<typeof keptBotSchema>;
export type Briefed = z.infer<typeof briefedSchema>;

/** How one of the bot's tasks was briefed, or undefined for a task not the bot's. */
export function briefedOf(bot: KeptBot, taskId: string): Briefed | undefined {
  return [bot.chat, ...bot.retiring, ...bot.runs].find((kept) => kept?.task === taskId);
}

const fileSchema = z.object({ v: z.literal(1), bots: z.array(keptBotSchema) });

/**
 * The bots and their chats (docs/bots.md, "Where bots are kept"): the one
 * writer of `bots/bots.json` and each bot's `bots/<id>/chat.jsonl` in the
 * app's folder on the first mate's computer. The list is small and read
 * whole; a write replaces it through a rename, so a reader never sees half
 * a file. A chat only grows, a line per entry, and goes with its bot.
 */
export class BotStore {
  private bots: KeptBot[] = [];
  /** Why the saved bots could not be read: no change is written over them while it stands. */
  private unreadable: string | undefined;

  constructor(private readonly dir: string) {
    this.load();
  }

  list(): readonly KeptBot[] {
    return this.bots;
  }

  get(id: string): KeptBot | undefined {
    return this.bots.find((bot) => bot.id === id);
  }

  /** The bot whose chat, replaced chat still closing, or open run this task is. */
  ownerOf(taskId: string): KeptBot | undefined {
    return this.bots.find((bot) => briefedOf(bot, taskId) !== undefined);
  }

  /** The bot a rule's runs go to. */
  targetOf(ruleId: string): KeptBot | undefined {
    return this.bots.find((bot) => bot.rules.includes(ruleId));
  }

  put(bot: KeptBot): void {
    this.writable();
    const at = this.bots.findIndex((kept) => kept.id === bot.id);
    // A rule's runs go to one bot: naming it here takes it from any other.
    const others = this.bots.map((kept) =>
      kept.id === bot.id
        ? kept
        : { ...kept, rules: kept.rules.filter((r) => !bot.rules.includes(r)) },
    );
    this.bots = at < 0 ? [...others, bot] : others.map((kept) => (kept.id === bot.id ? bot : kept));
    this.save();
  }

  update(id: string, change: (bot: KeptBot) => KeptBot): KeptBot | undefined {
    const bot = this.get(id);
    if (!bot) return undefined;
    this.writable();
    const next = change(bot);
    this.bots = this.bots.map((kept) => (kept.id === id ? next : kept));
    this.save();
    return next;
  }

  remove(id: string): boolean {
    if (!this.get(id)) return false;
    this.writable();
    this.bots = this.bots.filter((bot) => bot.id !== id);
    this.save();
    rmSync(join(this.dir, id), { recursive: true, force: true });
    return true;
  }

  append(
    id: string,
    entry: { from: BotChatFrom; text: string; task?: string; rule?: string },
    at: number,
  ): BotChatEntry {
    const line: BotChatEntry = { at, ...entry };
    mkdirSync(join(this.dir, id), { recursive: true });
    appendFileSync(this.chatPath(id), `${JSON.stringify(line)}\n`, { mode: 0o600 });
    return line;
  }

  /** The newest lines of a bot's chat, oldest first; a line that cannot be read is left out. */
  chat(id: string, newest = BOT_CHAT_SHOWN): BotChatEntry[] {
    let text: string;
    try {
      text = tail(this.chatPath(id), newest);
    } catch {
      return [];
    }
    const lines = text.split("\n").filter(Boolean).slice(-newest);
    return lines.flatMap((line) => {
      try {
        const parsed = botChatEntrySchema.safeParse(JSON.parse(line));
        return parsed.success ? [parsed.data] : [];
      } catch {
        return [];
      }
    });
  }

  private chatPath(id: string): string {
    return join(this.dir, id, "chat.jsonl");
  }

  private get path(): string {
    return join(this.dir, "bots.json");
  }

  /** A missing file is no bots; one that cannot be read lists none and is never written over. */
  private load(): void {
    let raw: string;
    try {
      raw = readFileSync(this.path, "utf8");
    } catch {
      return;
    }
    try {
      this.bots = fileSchema.parse(JSON.parse(raw)).bots;
    } catch (caught) {
      this.unreadable = caught instanceof Error ? caught.message : String(caught);
      console.warn(
        `[bots] ${this.path} cannot be read; no bot changes are saved:`,
        this.unreadable,
      );
    }
  }

  private writable(): void {
    if (this.unreadable !== undefined)
      throw new Error(
        "The saved bots cannot be read, so no change to them is saved. Nothing was changed.",
      );
  }

  private save(): void {
    mkdirSync(this.dir, { recursive: true });
    const next = `${this.path}.next`;
    writeFileSync(next, JSON.stringify({ v: 1, bots: this.bots }, null, 2), { mode: 0o600 });
    renameSync(next, this.path);
  }
}

/** How much of a chat file one step back from its end reads. */
const TAIL_STEP_BYTES = 64 * 1024;

/**
 * The end of a file holding at least `lines` whole lines, or the whole file
 * when it holds fewer: read backwards a step at a time, so a long chat
 * costs only what the page shows.
 */
function tail(path: string, lines: number): string {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const chunks: Buffer[] = [];
    let start = size;
    let breaks = 0;
    while (start > 0 && breaks <= lines) {
      const length = Math.min(TAIL_STEP_BYTES, start);
      start -= length;
      const chunk = Buffer.alloc(length);
      readSync(fd, chunk, 0, length, start);
      chunks.unshift(chunk);
      for (const byte of chunk) if (byte === 0x0a) breaks += 1;
    }
    const text = Buffer.concat(chunks).toString("utf8");
    // A read that stopped inside the file begins mid-line: that line is dropped.
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}
