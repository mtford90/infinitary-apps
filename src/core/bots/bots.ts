import { randomUUID } from "node:crypto";
import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { ActionActor } from "@shared/actions";
import {
  BOT_MEMORY_SHOWN_BYTES,
  type Bot,
  type BotEdit,
  type BotMessage,
  type BotPage,
  type BotStatus,
  type BotsList,
  type BotView,
  botSchema,
} from "@shared/bots";
import type { FmEvent } from "@shared/events";
import * as m from "@shared/i18n/messages.generated";
import { shortTaskTitle } from "@shared/taskTitle";
import type { HandoverFile } from "@shared/work";
import { z } from "zod";
import { parseSpawnIntent } from "../orchestrator/intentBrief";
import { NOTICE_WORDS } from "../orchestrator/noticeWakes";
import {
  type ReportSortFacts,
  type ReportSortRule,
  stillMoving,
  type Witnesses,
} from "../orchestrator/reportSort";
import type { TypedWake } from "../orchestrator/wakes";
import type { TaskRecord } from "../storage/taskRecords";
import { handoverFileName } from "../tasks/handoverFiles";
import { TaskService } from "../tasks/taskService";
import { botRules, chatGoal, firstmateWords, MEMORY_LIST_FILE, runGoal } from "./botBrief";
import { type BotStore, type Briefed, briefedOf, type KeptBot } from "./botStore";
import type { Webhooks } from "./webhooks";

/** How often words still waiting for a bot's conversation are tried again. */
const WAITING_RETRY_MS = 15_000;

/** A file handed back for the memory folder: its path in the workspace and its bytes. */
type MemoryFile = { path: string; bytes: Buffer };

/** The kept name of the list a report hands back saying where each memory file goes. */
const KEPT_MEMORY_LIST = /^[0-9a-f]{16}-memory\.json$/;

/** That list: each memory file's path inside the folder, and the name of the file handed for it. */
const memoryListSchema = z.array(z.strictObject({ path: z.string(), file: z.string() })).min(1);

type BotsOptions = {
  store: BotStore;
  webhooks?: Webhooks;
  now: () => number;
  broadcastEvent: (event: FmEvent) => void;
  /** Every computer a bot may live on, by id and name: the first mate's own first, as `this-mac`. */
  computers: () => readonly { id: string; name: string }[];
  tasks: Pick<TaskService, "get">;
  /** Files a bot's conversation or run as a when-ready task with no project. */
  plan: (input: {
    title: string;
    intent: ReturnType<typeof parseSpawnIntent>;
    blockedBy?: string[];
    startPolicy: "when-ready";
    shape: {
      internal_step: true;
      runs_on_ask: string;
      ongoing?: true;
      override_model_id?: string;
    };
    origin?: { kind: "automation"; ruleId: string; name?: string; run: number };
  }) => TaskRecord;
  /** The captain's words into a started conversation, as the Crewmate tab sends them. */
  tellAsCaptain: (taskId: string, text: string) => Promise<{ ok: boolean; text?: string }>;
  /** The first mate's words into a started conversation. */
  tellAsFirstmate: (taskId: string, text: string) => Promise<unknown>;
  /**
   * Closes a bot's task: a run whose report was its answer, or a chat the
   * bot's changed settings replace.
   */
  close: (taskId: string, why: "answered" | "replaced") => Promise<void>;
  /**
   * The skills a task on this computer is served for this runbook, by name;
   * empty when it serves none there, so the bot cannot follow its rules.
   */
  runbookSkills: (runbook: string, computer: string) => readonly string[];
  /** A task's typed facts now, as the idle ladder reads them (`IdleLadder.witnesses`). */
  witnesses: (taskId: string) => Witnesses;
  /** The cards on the captain's screen about a task. */
  openCards: (taskId: string) => readonly { id: string; title: string }[];
  /** The Automation rules, by id, name and state. */
  rules: () => readonly { id: string; name?: string; prompt: string }[];
  /** The personal workspace and its one writer's save of memory files. */
  memory: {
    dir: () => string;
    /** Saves each file inside `under`, a folder of the workspace, refusing one that leaves it. */
    save: (files: readonly MemoryFile[], message: string, under: string) => Promise<unknown>;
  };
};

/**
 * Bots (docs/bots.md): standing agents the captain keeps, each with one
 * chat on its computer, one memory folder and the Automation rules whose
 * runs go to it instead of to the first mate.
 *
 * A bot's chat is one standing task with no project, its first words its
 * start; every later message is told to that conversation. A rule's run is
 * a fresh task on the bot's computer, filed with the rule's run as its
 * origin so it is handed the rule's notes, and closed once its report is
 * in and nothing of it still moves. Runs of one bot go one after another:
 * each waits on the run before it. Every report of a bot's task posts to
 * its chat and wakes nobody unless it asks the first mate or another row
 * of the sort holds it (`reportSort.ts`, row "bot").
 */
export class Bots {
  private timer: ReturnType<typeof setInterval> | undefined;
  /** Each bot's delivery of waiting words, one at a time, so no words go twice. */
  private readonly drains = new Map<string, Promise<void>>();
  /** Replaced chats whose close is under way, so none is closed twice. */
  private readonly retiringNow = new Set<string>();

  constructor(private readonly options: BotsOptions) {}

  get webhooks() {
    return this.options.webhooks;
  }

  start(): void {
    this.timer ??= setInterval(() => {
      void this.deliverWaiting();
      void this.retire();
    }, WAITING_RETRY_MS);
    this.timer.unref?.();
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  list(): BotsList {
    return { bots: this.options.store.list().map((bot) => this.view(bot)) };
  }

  async page(args: { id: string; file?: string | undefined }): Promise<BotPage> {
    const bot = this.mustGet(args.id);
    const root = await this.realMemoryRoot(bot);
    const files = root ? await listFiles(root) : null;
    const shown = args.file && files ? files.find((file) => file.path === args.file) : undefined;
    const file = root && shown ? await readShown(root, join(root, shown.path)) : undefined;
    return {
      bot: this.view(bot),
      chat: this.options.store.chat(bot.id),
      memory: {
        state: files === null ? "missing" : "ready",
        files: files ?? [],
        ...(shown && file ? { file: { path: shown.path, ...file } } : {}),
      },
    };
  }

  /** Adds a bot, or changes one; a new one needs every field but model. */
  edit(edit: BotEdit): { text: string } {
    const kept = this.options.store.get(edit.id);
    const { rules, model, ...fields } = edit;
    const merged: Record<string, unknown> = kept ? { ...botOf(kept) } : {};
    for (const [key, value] of Object.entries(fields)) if (value !== undefined) merged[key] = value;
    if (model === null) delete merged.model;
    else if (model !== undefined) merged.model = model;
    const parsed = botSchema.safeParse(merged);
    if (!parsed.success)
      throw new Error(
        kept
          ? `Nothing was changed: ${parsed.error.issues.map((issue) => issue.message).join("; ")}.`
          : "Nothing was added: a new bot needs its name, purpose, runbook, memory folder and computer.",
      );
    if (
      kept?.hooks?.length &&
      (kept.computer !== parsed.data.computer ||
        kept.hooks.some((h) => rules && !rules.includes(h.rule)))
    )
      throw new Error(m.botsWebhookLocked());
    if (
      rules?.some((rule) =>
        this.options.store
          .list()
          .some((b) => b.id !== edit.id && b.hooks?.some((h) => h.rule === rule)),
      )
    )
      throw new Error(m.botsWebhookLocked());
    this.checkComputer(parsed.data.computer);
    this.skillsOf(parsed.data);
    const known = new Set(this.options.rules().map((rule) => rule.id));
    const unknown = (rules ?? []).filter((id) => !known.has(id));
    if (unknown.length > 0)
      throw new Error(
        `Nothing was changed: no automation has the id ${unknown.join(", ")}. Its id is in automation-edit's current value.`,
      );
    // A chat is briefed with every field of its bot, so a change to any of
    // them replaces it: the next words start one briefed as the bot is now,
    // and the old one stays the bot's until it has answered what it took.
    const replaced =
      kept?.chat && JSON.stringify(botOf(kept)) !== JSON.stringify(parsed.data)
        ? kept.chat
        : undefined;
    this.options.store.put({
      ...parsed.data,
      ...(kept?.hooks ? { hooks: kept.hooks } : {}),
      createdAt: kept?.createdAt ?? this.options.now(),
      ...(kept?.chat && !replaced ? { chat: kept.chat } : {}),
      retiring: [...(kept?.retiring ?? []), ...(replaced ? [replaced] : [])],
      rules: rules ?? kept?.rules ?? [],
      runs: kept?.runs ?? [],
      waiting: kept?.waiting ?? [],
    });
    if (replaced) void this.retire();
    return {
      text: kept
        ? m.botsChanged({ name: parsed.data.name })
        : m.botsAdded({ name: parsed.data.name }),
    };
  }

  /** Takes a bot away: its chat goes, its rules wake the first mate again, and its open tasks stay as they are. The trail is the catalog's. */
  remove(id: string): { text: string } {
    const bot = this.mustGet(id);
    if (bot.hooks?.length) throw new Error(m.botsWebhookLocked());
    this.options.store.remove(id);
    return { text: m.botsRemoved({ name: bot.name }) };
  }

  /**
   * Words for a bot: kept in its chat and told to its conversation, which
   * the first words start. Words sent before the conversation can take them
   * wait in the bot's record and go once it can (`deliverWaiting`).
   */
  async message(message: BotMessage): Promise<{ text: string }> {
    const bot = this.mustGet(message.bot);
    const from = message.from ?? "captain";
    this.options.store.append(bot.id, { from, text: message.text }, this.options.now());
    const chat = bot.chat ? this.options.tasks.get(bot.chat.task) : undefined;
    if (!chat || TaskService.isClosed(chat)) {
      const record = this.openChat(bot, message.text, from);
      return { text: m.botsChatStarted({ name: bot.name, task: record.key || record.id }) };
    }
    this.options.store.update(bot.id, (kept) => ({
      ...kept,
      waiting: [
        ...kept.waiting,
        { id: randomUUID(), at: this.options.now(), from, text: message.text },
      ],
    }));
    await this.deliverWaiting(bot.id);
    return { text: m.botsTold({ name: bot.name }) };
  }

  /**
   * Tells each bot's conversation the words that wait for it, oldest
   * first, once it has started; words that do not go stay for the next try.
   * One bot's deliveries run one after another, each reading the words
   * still waiting when it starts, and a word leaves the record only once
   * its conversation took it.
   */
  async deliverWaiting(only?: string): Promise<void> {
    const ids = this.options.store
      .list()
      .map((bot) => bot.id)
      .filter((id) => !only || id === only);
    await Promise.all(ids.map((id) => this.drain(id)));
  }

  private drain(id: string): Promise<void> {
    const next = (this.drains.get(id) ?? Promise.resolve()).then(() => this.deliverTo(id));
    this.drains.set(id, next);
    void next.finally(() => {
      if (this.drains.get(id) === next) this.drains.delete(id);
    });
    return next;
  }

  private async deliverTo(id: string): Promise<void> {
    const bot = this.options.store.get(id);
    const chat = bot?.chat ? this.options.tasks.get(bot.chat.task) : undefined;
    if (!bot || !chat || chat.status === "open" || TaskService.isClosed(chat)) return;
    for (const words of bot.waiting) {
      const told =
        words.from === "captain"
          ? (await this.options.tellAsCaptain(chat.id, words.text)).ok
          : await this.options.tellAsFirstmate(chat.id, firstmateWords(words.text)).then(
              () => true,
              () => false,
            );
      if (!told) break;
      this.options.store.update(id, (kept) => ({
        ...kept,
        waiting: kept.waiting.filter((waiting) => waiting.id !== words.id),
      }));
    }
  }

  /**
   * Closes each replaced chat once it is at rest, so guidance it took but
   * has not read yet is answered first; one closed some other way just
   * leaves the bot. Each stays the bot's until its close has gone through.
   */
  async retire(): Promise<void> {
    for (const bot of this.options.store.list())
      for (const old of bot.retiring) {
        if (this.retiringNow.has(old.task)) continue;
        const record = this.options.tasks.get(old.task);
        const closed = !record || TaskService.isClosed(record);
        const idle =
          record?.status === "active" &&
          record.activity !== "starting" &&
          record.activity !== "running";
        const quiet =
          idle &&
          atRest(this.options.witnesses(old.task)) &&
          this.options.openCards(old.task).length === 0;
        if (!closed && !quiet) continue;
        this.retiringNow.add(old.task);
        try {
          if (!closed) await this.options.close(old.task, "replaced");
          this.options.store.update(bot.id, (kept) => ({
            ...kept,
            retiring: kept.retiring.filter((entry) => entry.task !== old.task),
          }));
        } catch {
          // Tried again on the next tick.
        } finally {
          this.retiringNow.delete(old.task);
        }
      }
  }

  /**
   * A rule's run, when a bot takes its rule (Scheduler's delivery, inside
   * its transaction): the task it went to, or undefined for a rule no bot
   * takes, which wakes the first mate as before. Every run is a task of its
   * own, with what this run came with, waiting on the bot's run before it.
   */
  take(
    rule: { id: string; name?: string },
    run: number,
    wake: () => TypedWake,
  ): string | undefined {
    const bot = this.options.store.targetOf(rule.id);
    if (!bot) return undefined;
    const open = bot.runs.filter((kept) => {
      const record = this.options.tasks.get(kept.task);
      return record !== undefined && !TaskService.isClosed(record);
    });
    const facts = wake().facts;
    const prompt = facts.kind === "scheduled" ? facts.prompt : "";
    // A rule with no name goes by its prompt's start, as its notes do.
    const name = rule.name?.trim() || prompt.trim().slice(0, 60) || rule.id;
    try {
      const skills = this.skillsOf(bot);
      const record = this.options.plan({
        title: shortTaskTitle(`${bot.name}: ${name}`),
        intent: parseSpawnIntent({
          // The words the first mate would have been woken with: the rule,
          // its project and where it is declared, and its events with their
          // Only if, so a bot's run means what the rule means.
          goal: runGoal(
            bot,
            facts.kind === "scheduled"
              ? NOTICE_WORDS.scheduled(facts, { ways: [], text: "" }).replace(/^\[fm-op\] /, "")
              : prompt,
          ),
          constraints: [
            { kind: "read-only" },
            {
              kind: "free",
              text: botRules(bot, this.options.memory.dir(), skills),
            },
          ],
        }),
        // One run at a time: each waits on the one filed before it.
        ...(open.length > 0 ? { blockedBy: open.map((kept) => kept.task).slice(-1) } : {}),
        startPolicy: "when-ready",
        shape: this.shape(bot),
        origin: {
          kind: "automation",
          ruleId: rule.id,
          ...(rule.name ? { name: rule.name } : {}),
          run,
        },
      });
      const still = new Set(open.map((kept) => kept.task));
      this.options.store.update(bot.id, (kept) => ({
        ...kept,
        runs: [
          ...kept.runs.filter((r) => still.has(r.task)),
          // As it was briefed, so a later edit of the bot never sends this
          // run's files somewhere else or opens it with other rules.
          { ...this.briefing(bot, record.id, skills), rule: rule.id },
        ],
      }));
      this.options.store.append(
        bot.id,
        { from: "rule", text: prompt, task: record.key || record.id, rule: name },
        this.options.now(),
      );
      return record.id;
    } catch (caught) {
      // A public payload belongs to this bot alone. Throw through the schedule transaction so its cursor stays put.
      if (bot.hooks?.some((hook) => hook.rule === rule.id)) throw caught;
      // Ordinary rules wake the first mate instead, with the reason in the feed.
      this.options.broadcastEvent({
        type: "firstmate_note",
        text: m.botsRunNotTaken({
          name: bot.name,
          rule: name,
          reason: caught instanceof Error ? caught.message : String(caught),
        }),
      });
      return undefined;
    }
  }

  /** Whether this task is a bot's chat or one of its runs. */
  owns(taskId: string): boolean {
    return this.options.store.ownerOf(taskId) !== undefined;
  }

  /**
   * A bot task's report, once sorted: it posts to the bot's chat, and a run
   * whose report sorted as the bot row, keeps no card up and has nothing
   * still moving or waited on closes, answered. It stays the bot's until
   * the close holds.
   */
  heard(
    taskId: string,
    report: string,
    sorted: { rule: ReportSortRule },
    facts: ReportSortFacts,
  ): void {
    const bot = this.options.store.ownerOf(taskId);
    if (!bot || !report.trim()) return;
    const record = this.options.tasks.get(taskId);
    this.options.store.append(
      bot.id,
      { from: "bot", text: report, ...(record ? { task: record.key || record.id } : {}) },
      this.options.now(),
    );
    // A replaced chat that has answered may now be at rest.
    if (bot.retiring.some((old) => old.task === taskId)) setTimeout(() => void this.retire(), 0);
    const run = bot.runs.some((kept) => kept.task === taskId);
    // Only the sort's own bot row: any other row is a fact someone still acts on.
    const answered =
      sorted.rule === "bot" &&
      atRest(facts) &&
      !facts.checkBack &&
      !facts.waitedOn &&
      !facts.recovery &&
      this.options.openCards(taskId).length === 0;
    if (!run || !answered) return;
    // Out of the sort's turn, which this close would end.
    setTimeout(
      () =>
        void this.options
          .close(taskId, "answered")
          .then(() =>
            this.options.store.update(bot.id, (kept) => ({
              ...kept,
              runs: kept.runs.filter((r) => r.task !== taskId),
            })),
          )
          .catch(() => {}),
      0,
    );
  }

  /**
   * The memory files a report hands back, saved into the folder its task
   * was briefed with and committed in one commit before the report counts.
   * `memory.json` among the files names each one's path inside the folder,
   * so a path arrives exactly as the bot wrote it, never through a handed
   * file's kept name. Refused whole, with words the bot acts on, for a path
   * that leaves the folder or is named twice, a file not handed, two handed
   * files of one name, or one that is not text. A report with no list
   * saves nothing here.
   */
  async takeBack(taskId: string, dir: string, files: readonly HandoverFile[]): Promise<void> {
    const bot = this.options.store.ownerOf(taskId);
    const list = files.find((file) => KEPT_MEMORY_LIST.test(file.file));
    if (!bot || !list) return;
    const folder = briefedOf(bot, taskId)?.memory ?? bot.memory;
    const refuse = (why: string) =>
      // i18n-exempt: served to the bot's crewmate, which acts on it
      new Error(`${why} Nothing was saved to your memory folder; fix it and report again.`);
    let entries: z.infer<typeof memoryListSchema>;
    try {
      entries = memoryListSchema.parse(JSON.parse(await readFile(join(dir, list.file), "utf8")));
    } catch {
      throw refuse(
        // i18n-exempt: served to the bot's crewmate, which acts on it
        `${MEMORY_LIST_FILE} must be a list of {"path", "file"} pairs: each memory file's path inside the folder and the name of the file you hand for it.`,
      );
    }
    const memory: MemoryFile[] = [];
    for (const { path, file } of entries) {
      if (!insideFolder(path))
        throw refuse(
          // i18n-exempt: served to the bot's crewmate, which acts on it
          `${path} is not a path inside your memory folder: name it from the folder, with / between folders and no empty, . or .. parts.`,
        );
      if (entries.filter((entry) => entry.path === path).length > 1)
        // i18n-exempt: served to the bot's crewmate, which acts on it
        throw refuse(`${path} is named more than once in ${MEMORY_LIST_FILE}.`);
      const handed = files.filter(
        (kept) => kept !== list && handoverFileName(file, kept.sha256) === kept.file,
      );
      const [only] = handed;
      // i18n-exempt: served to the bot's crewmate, which acts on it
      if (!only) throw refuse(`${file}, named for ${path}, is not among your report's files.`);
      if (handed.some((kept) => kept.sha256 !== only.sha256))
        // i18n-exempt: served to the bot's crewmate, which acts on it
        throw refuse(`Your report hands more than one file named ${file}; give each its own name.`);
      const bytes = await readFile(join(dir, only.file));
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        // i18n-exempt: served to the bot's crewmate, which acts on it
        throw refuse(`${path} is not plain text.`);
      }
      memory.push({ path: `${folder}/${path}`, bytes });
    }
    const record = this.options.tasks.get(taskId);
    await this.options.memory.save(
      memory,
      // i18n-exempt: a commit message in the workspace's git history, which the app writes in English
      `${bot.name} saved its memory${record?.key ? ` (${record.key})` : ""}\n\n${memory.map((file) => file.path).join("\n")}`,
      folder,
    );
  }

  /**
   * Refuses to open a bot's conversation whose session is not served the
   * runbook skills its brief names, as this runbook's own: `served` are the
   * skills the crew's session stages for it now (`CrewSessions`).
   */
  checkServed(taskId: string, served: readonly string[]): void {
    const bot = this.options.store.ownerOf(taskId);
    const briefed = bot && briefedOf(bot, taskId);
    if (!bot || !briefed) return;
    const computer = this.options.tasks.get(taskId)?.shape?.runs_on_ask ?? bot.computer;
    const own = this.options.runbookSkills(briefed.runbook, computer);
    const missing = briefed.skills.filter(
      (skill) => !served.includes(skill) || !own.includes(skill),
    );
    if (missing.length > 0)
      throw new Error(
        // i18n-exempt: a refusal of the start, served to the first mate
        `${bot.name} could not start: its brief names the ${missing.length === 1 ? "skill" : "skills"} ${missing.join(", ")} of the runbook ${briefed.runbook}, which a task on ${this.computerName(computer)} is no longer served from that runbook. Turn the runbook on, or rename a skill another on runbook also names, then start it again.`,
      );
  }

  private openChat(bot: KeptBot, text: string, from: "captain" | "firstmate"): TaskRecord {
    const skills = this.skillsOf(bot);
    const record = this.options.plan({
      title: shortTaskTitle(m.botsChatTitle({ name: bot.name })),
      intent: parseSpawnIntent({
        goal: chatGoal(bot),
        ...(from === "captain" ? { user_words: text } : {}),
        constraints: [
          { kind: "read-only" },
          { kind: "free", text: botRules(bot, this.options.memory.dir(), skills) },
          ...(from === "firstmate" ? [{ kind: "free", text: firstmateWords(text) }] : []),
        ],
      }),
      startPolicy: "when-ready",
      shape: { ...this.shape(bot), ongoing: true },
    });
    // Words still waiting for a chat that closed go to this one once it starts.
    this.options.store.update(bot.id, (kept) => ({
      ...kept,
      chat: this.briefing(bot, record.id, skills),
    }));
    return record;
  }

  private briefing(bot: Bot, task: string, skills: readonly string[]): Briefed {
    return { task, memory: bot.memory, runbook: bot.runbook, skills: [...skills] };
  }

  private shape(bot: Bot) {
    return {
      internal_step: true as const,
      runs_on_ask: bot.computer,
      ...(bot.model ? { override_model_id: bot.model } : {}),
    };
  }

  private view(bot: KeptBot): BotView {
    const tasks = [bot.chat, ...bot.retiring, ...bot.runs].flatMap((briefed) => {
      const record = briefed ? this.options.tasks.get(briefed.task) : undefined;
      return record && !TaskService.isClosed(record) ? [record] : [];
    });
    const needsYou = tasks.flatMap((task) =>
      this.options.openCards(task.id).map((card) => ({
        cardId: card.id,
        taskId: task.id,
        title: card.title,
      })),
    );
    const rules = this.options.rules();
    return {
      ...botOf(bot),
      computerName: this.computerName(bot.computer),
      status: statusOf(tasks, needsYou.length),
      needsYou,
      rules: bot.rules.flatMap((id) => {
        const rule = rules.find((entry) => entry.id === id);
        return rule ? [{ id, name: rule.name || rule.prompt.slice(0, 60) }] : [];
      }),
    };
  }

  private computerName(computer: string): string {
    return this.options.computers().find((entry) => entry.id === computer)?.name ?? computer;
  }

  private checkComputer(computer: string): void {
    const known = this.options.computers();
    if (!known.some((entry) => entry.id === computer))
      // i18n-exempt: a refusal served to the first mate's tool
      throw new Error(
        `Nothing was changed: ${computer} is not a computer of the captain's. Name one by its id: ${known.map((entry) => `${entry.id} for ${entry.name}`).join(", ")}.`,
      );
  }

  /**
   * The memory folder's real path, or null when it is missing or, through
   * a link, lies outside the personal workspace.
   */
  private async realMemoryRoot(bot: Bot): Promise<string | null> {
    try {
      const workspace = await realpath(this.options.memory.dir());
      const root = await realpath(join(workspace, bot.memory));
      return inside(root, workspace) ? root : null;
    } catch {
      return null;
    }
  }

  /** The runbook's skills on the bot's computer, refused with words when it serves none there. */
  private skillsOf(bot: Bot): readonly string[] {
    const skills = this.options.runbookSkills(bot.runbook, bot.computer);
    if (skills.length === 0)
      // i18n-exempt: a refusal served to the first mate's tool
      throw new Error(
        `The runbook ${bot.runbook} gives a task on ${this.computerName(bot.computer)} no skill, so ${bot.name} could not follow its rules there. Name a runbook that is on and has a skill (runbooks list), or turn it on, and try again.`,
      );
    return skills;
  }

  private mustGet(id: string): KeptBot {
    const bot = this.options.store.get(id);
    if (!bot) {
      const names = this.options.store
        .list()
        .map((kept) => `${kept.id} (${kept.name})`)
        .join(", ");
      throw new Error(
        `No bot has the id ${id}. ${names ? `The bots are ${names}.` : "There are no bots yet."}`,
      );
    }
    return bot;
  }
}

function botOf(kept: KeptBot): Bot {
  return {
    id: kept.id,
    name: kept.name,
    purpose: kept.purpose,
    runbook: kept.runbook,
    memory: kept.memory,
    computer: kept.computer,
    ...(kept.model ? { model: kept.model } : {}),
  };
}

/**
 * Nothing of a bot's task still moves or waits on anyone - no work running,
 * no card, thread or ask unanswered, no put-off card and no wait on other
 * work, stopped or not - so closing it drops no words, card or wait.
 */
function atRest(facts: Witnesses): boolean {
  return (
    !stillMoving(facts) &&
    !facts.threadAwaitingAuthor &&
    !facts.decisionCardOpen &&
    !facts.answerReady &&
    !facts.finishedCardUp &&
    !facts.askedFirstmate &&
    !facts.captainGateOwed &&
    !facts.putOff &&
    !facts.waitsOnUnstarted &&
    !facts.waitsOnStopped
  );
}

/** Waiting while a card is up; working while a turn runs or a run waits to start; idle otherwise. */
function statusOf(tasks: readonly TaskRecord[], needs: number): BotStatus {
  if (needs > 0) return "waiting";
  const working = tasks.some(
    (task) => task.status === "open" || task.activity === "starting" || task.activity === "running",
  );
  return working ? "working" : "idle";
}

/** Whether a path names a file inside a folder, written from it with `/` and no empty, `.` or `..` part. */
function insideFolder(path: string): boolean {
  return (
    !path.includes("\\") &&
    !path.includes("\0") &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

/** The memory folder's files, by path inside it, or null when the folder is not there. */
async function listFiles(root: string): Promise<{ path: string; bytes: number }[] | null> {
  const found: { path: string; bytes: number }[] = [];
  const walk = async (dir: string, depth: number): Promise<boolean> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory() && depth < 4) await walk(path, depth + 1);
      else if (entry.isFile()) {
        const info = await stat(path).catch(() => undefined);
        if (info) found.push({ path: relative(root, path).split(sep).join("/"), bytes: info.size });
      }
    }
    return true;
  };
  if (!(await walk(root, 0))) return null;
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

/** Whether a real path is the root or lies under it. */
function inside(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}${sep}`);
}

/**
 * A memory file's text, read only as far as the page shows it, and only
 * when its real path stays inside the folder's.
 */
async function readShown(
  root: string,
  path: string,
): Promise<{ text: string; cut: boolean } | undefined> {
  try {
    if (!inside(await realpath(path), root)) return undefined;
    const handle = await open(path, "r");
    try {
      const bytes = Buffer.alloc(BOT_MEMORY_SHOWN_BYTES + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      const cut = bytesRead > BOT_MEMORY_SHOWN_BYTES;
      return {
        text: new TextDecoder("utf-8").decode(
          bytes.subarray(0, Math.min(bytesRead, BOT_MEMORY_SHOWN_BYTES)),
        ),
        cut,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/**
 * Who wrote words for a bot's chat is who asked, never what the request
 * says: the captain's own window or panel, or the first mate.
 */
export function botMessageFrom<A extends readonly unknown[]>(
  channel: string,
  args: A,
  actor: ActionActor,
): A {
  if (channel !== "inf:bots:message") return args;
  const message = args[0] as BotMessage;
  const from = actor.kind === "captain" ? "captain" : "firstmate";
  return [{ ...message, from }, ...args.slice(1)] as unknown as A;
}
