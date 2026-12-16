/**
 * Bots as the crew runs them (docs/bots.md): the approved Bots plan's chat,
 * runs from a rule, hand-offs to the first mate and memory, each played
 * through the real crew supervisor, task record, report sort and Scheduler,
 * with a scripted crewmate in the model's place.
 */

import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TASK_TITLE_MAX } from "@shared/taskTitle";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  type SetupExtras,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CoreServices } from "../coreServices";
import { createCoreDispatcher } from "../dispatcher";
import { Scheduler } from "../orchestrator/scheduler";
import { Runbooks } from "../runbooks/runbooks";
import { ScheduleStore } from "../storage/scheduleStore";
import { handoverFileName } from "../tasks/handoverFiles";
import { seedTask } from "../tasks/seedTask";
import type { Bots } from "./bots";
import { startHomeBots } from "./homeBots";

fakeCrewTimersEachTest();

const started: Bots[] = [];
afterEach(() => {
  for (const bots of started.splice(0)) bots.dispose();
});

const INSIGHTS = {
  id: "insights",
  name: "Insights",
  purpose: "Watch how learners use Tiwtor and say what changed.",
  runbook: "tiwtor-insights",
  memory: "bots/insights",
  computer: "this-mac",
};

/** The runbooks a bot may name, by id, with the skills each serves a task with no project. */
const RUNBOOK_SKILLS: Record<string, string[]> = {
  "tiwtor-insights": ["tiwtor-insights"],
  "release-watch": ["release-watch"],
};

function world(
  extras: SetupExtras = {},
  workspaceDir = "/captain/personal",
  skills: Record<string, string[]> = RUNBOOK_SKILLS,
  runbooks: Pick<Runbooks, "crewSkillsOf"> = { crewSkillsOf: (id) => skills[id] ?? [] },
) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, extras);
  const fired: string[] = [];
  const scheduler = new Scheduler({
    store: new ScheduleStore(h.db),
    notify: (wake) => fired.push(wake.facts.kind === "scheduled" ? wake.facts.prompt : ""),
    broadcastEvent: (event) => h.events.push(event),
  });
  // As the home binds them (startHomeAutomation): a run's brief carries its rule's notes.
  h.supervisor.bindRuleNotes(scheduler);
  const saved: { paths: string[]; text: string[]; message: string }[] = [];
  const bots = startHomeBots({
    userData: scratchDir("infinitary-bots-"),
    now: () => Date.now(),
    broadcastEvent: (event) => h.events.push(event),
    computers: { list: () => [{ id: "mill-device", name: "mill" }] },
    runbooks,
    policyOf: () => ({ disablePersonalResources: false }),
    homeName: () => "Studio",
    tasks: h.tasks,
    supervisor: h.supervisor,
    scheduler,
    personal: {
      workspaceDir,
      saveFiles: async (files, message) => {
        saved.push({
          paths: files.map((file) => file.path),
          text: files.map((file) => Buffer.from(file.bytes).toString("utf8")),
          message,
        });
        return { committed: true } as never;
      },
    },
  });
  bots.start();
  started.push(bots);
  return { ...h, crewmate, scheduler, fired, saved, bots };
}

/** The bot's tasks, oldest first. */
const botTasks = (w: ReturnType<typeof world>) =>
  w.tasks.list().filter((task) => w.bots.owns(task.id));

const chatLines = async (w: ReturnType<typeof world>) =>
  (await w.bots.page({ id: "insights" })).chat.map((line) => [line.from, line.text]);

describe("a bot's chat", () => {
  it("starts one standing conversation on the bot's computer, steers later words into it and posts its answer without waking the first mate", async () => {
    const w = world();
    expect(w.bots.edit(INSIGHTS)).toEqual({ text: "Added the bot Insights." });

    const first = await w.bots.message({ bot: "insights", text: "What changed this week?" });
    expect(first.text).toMatch(/^Started Insights's chat \(.+\) with your words\.$/);
    await tick();
    const [chat] = botTasks(w);
    expect(chat).toMatchObject({ status: "active", activity: "running" });
    expect(w.specs.map((spec) => spec.taskId)).toEqual([chat?.id]);
    const brief = w.crewmate.promptCalls[0] ?? "";
    expect(brief).toContain("What changed this week?");
    expect(brief).toContain(
      "Your rules are the runbook tiwtor-insights: open its skill tiwtor-insights before anything else",
    );
    expect(brief).toContain("Your memory is the folder bots/insights in the personal workspace");

    expect(
      await w.bots.message({ bot: "insights", text: "Also look at the Welsh lessons." }),
    ).toEqual({
      text: "Told Insights.",
    });
    expect(w.crewmate.steer.mock.calls.map(([text]) => text).join("\n")).toContain(
      "Also look at the Welsh lessons.",
    );
    expect(botTasks(w)).toHaveLength(1);

    const opsBefore = w.ops.length;
    w.specs[0]?.onReport?.("Three learners stopped at the fractions quiz on Tuesday.");
    await endTurn(w.crewmate, chat?.id ?? "");
    expect(w.sorts.at(-1)).toEqual({ taskId: chat?.id, verdict: "routine", rule: "bot" });
    expect(w.ops.slice(opsBefore)).toEqual([]);
    expect(await chatLines(w)).toEqual([
      ["captain", "What changed this week?"],
      ["captain", "Also look at the Welsh lessons."],
      ["bot", "Three learners stopped at the fractions quiz on Tuesday."],
    ]);
    expect(w.tasks.get(chat?.id ?? "")?.status).not.toBe("done");

    // The idle ladder leaves a quiet chat alone, however long it waits.
    const sortsBefore = w.sorts.length;
    const week = 7 * 24 * 60 * 60 * 1000;
    w.supervisor.watch.reconcileIdle(Date.now() + week);
    w.supervisor.watch.reconcileIdle(Date.now() + 2 * week);
    await tick();
    expect(w.sorts.slice(sortsBefore)).toEqual([]);
    expect(w.ops.slice(opsBefore)).toEqual([]);
    expect(w.tasks.get(chat?.id ?? "")?.recoveryRung ?? 0).toBe(0);
  });

  it("keeps words sent before the conversation starts and tells each once, however many deliveries run at once", async () => {
    const w = world();
    // What the bot tells its conversation, whatever the lane then does with it.
    const told = [
      vi.spyOn(w.supervisor.steer, "steerFromCrewmateTab"),
      vi.spyOn(w.supervisor.steer, "steerInternal"),
    ];
    // The lane's own steers carry typed facts, never the bot's words.
    const words = () =>
      told.flatMap((spy) =>
        spy.mock.calls.flatMap(([, text]) => (typeof text === "string" ? [text] : [])),
      );
    w.bots.edit(INSIGHTS);
    await w.bots.message({ bot: "insights", text: "Start with last week." });
    // Filed but not started yet: these words wait in the bot's record.
    await w.bots.message({ bot: "insights", text: "And keep it short." });
    expect(words()).toEqual([]);
    // The retry tells them once the conversation runs.
    await vi.waitFor(() =>
      expect(botTasks(w)[0]).toMatchObject({ status: "active", activity: "running" }),
    );
    await w.bots.deliverWaiting();
    expect(words()).toEqual(["And keep it short."]);

    // Two messages and the retry timer deliver at the same moment.
    await Promise.all([
      w.bots.message({ bot: "insights", text: "Name the lesson." }),
      w.bots.message({ bot: "insights", text: "Say which week.", from: "firstmate" }),
      w.bots.deliverWaiting(),
    ]);
    expect(words()).toEqual([
      "And keep it short.",
      "Name the lesson.",
      "The first mate passes this on to you: Say which week.",
    ]);
    expect((await w.bots.page({ id: "insights" })).chat.map((line) => line.text)).toEqual([
      "Start with last week.",
      "And keep it short.",
      "Name the lesson.",
      "Say which week.",
    ]);
  });

  it("tells words still waiting for a chat that closed to the chat that replaces it", async () => {
    const w = world();
    w.bots.edit(INSIGHTS);
    await w.bots.message({ bot: "insights", text: "Start with last week." });
    await w.bots.message({ bot: "insights", text: "And keep it short." });
    const [closed] = botTasks(w);
    await w.supervisor.settling.closing.closeTask(closed?.id ?? "", {
      status: "dropped",
      reason: "cancelled",
      actor: "captain",
    });
    await w.bots.message({ bot: "insights", text: "Look at the Welsh lessons instead." });
    await tick();
    await w.bots.deliverWaiting();
    const [chat] = botTasks(w);
    expect(chat?.id).not.toBe(closed?.id);
    expect(w.crewmate.steer.mock.calls.map(([text]) => String(text)).join("\n")).toContain(
      "And keep it short.",
    );
  });

  it("passes the first mate's words on as its own with a line on the record, and refuses a bot that is not there, naming the bots", async () => {
    const w = world();
    w.bots.edit(INSIGHTS);
    const dispatch = createCoreDispatcher({
      services: {
        bots: w.bots,
        tasks: w.tasks,
        broadcastEvent: () => {},
      } as unknown as CoreServices,
      host: { app: { version: "1.0.0", platform: "darwin" } } as never,
      emit: () => {},
    });
    const firstmate = {
      kind: "firstmate" as const,
      wake: "captain" as const,
      action: "bot-message" as const,
      evidence: "The captain asked for the Welsh lessons to be checked.",
    };
    // The catalog's trail: the record's lines of the app's own changes.
    const trail = () =>
      w.tasks
        .list()
        .filter((task) => task.kind === "operation")
        .map((task) => task.title);
    // The catalog line marks who sent the words by the actor the dispatcher
    // heard, whatever the request claims.
    const answer = await dispatch(
      "inf:bots:message",
      [
        {
          bot: "insights",
          text: "The captain asks for a look at the Welsh lessons.",
          from: "captain",
        },
      ],
      firstmate,
    );
    expect(trail()).toEqual([(answer as { text: string }).text]);
    await tick();
    const brief = w.crewmate.promptCalls[0] ?? "";
    expect(brief).toContain(
      "The first mate passes this on to you: The captain asks for a look at the Welsh lessons.",
    );
    expect((await chatLines(w))[0]).toEqual([
      "firstmate",
      "The captain asks for a look at the Welsh lessons.",
    ]);

    // The captain's own words in the chat are the chat's line, not the record's.
    await dispatch("inf:bots:message", [{ bot: "insights", text: "Keep it short." }], {
      kind: "captain",
    });
    expect((await chatLines(w)).at(-1)).toEqual(["captain", "Keep it short."]);
    expect(trail()).toHaveLength(1);

    await expect(
      dispatch("inf:bots:message", [{ bot: "triage", text: "Hello" }], firstmate),
    ).rejects.toThrow("No bot has the id triage. The bots are insights (Insights).");
    expect(trail()).toHaveLength(1);
  });
});

describe("a bot's runs from a rule", () => {
  it("files the run on the bot's computer with no first mate turn, posts its report and closes it", async () => {
    const w = world();
    const rule = w.scheduler.create(
      { kind: "every", minutes: 30 },
      "Sweep yesterday's learner sessions.",
      true,
      "Daily sweep",
    );
    w.scheduler.saveNotes(rule.id, "Start with the fractions quiz; it is where learners stop.", {
      by: "captain",
    });
    w.bots.edit({ ...INSIGHTS, rules: [rule.id] });
    w.scheduler.tick((rule.nextFire ?? 0) + 1_000);
    expect(w.fired).toEqual([]);
    const [run] = botTasks(w);
    expect(run?.title).toBe("Insights: Daily sweep");
    const [history] = w.scheduler.history(rule.id);
    expect(history).toMatchObject({ state: "handled", tasks: [run?.id] });

    // The notes file is written and handed over on disk before the brief goes out.
    await vi.waitFor(() =>
      expect(w.tasks.get(run?.id ?? "")).toMatchObject({ status: "active", activity: "running" }),
    );
    const brief = w.crewmate.promptCalls[0] ?? "";
    expect(brief).toContain("As Insights, do one run of an automation that came due");
    expect(brief).toContain('"Daily sweep"');
    expect(brief).toContain("Sweep yesterday's learner sessions.");
    expect(brief).toContain("Your rules are the runbook tiwtor-insights");
    expect(brief).toContain(
      'This task serves the automation "Daily sweep". Notes its earlier runs wrote:',
    );

    w.specs[0]?.onReport?.("No learner got stuck yesterday.");
    await endTurn(w.crewmate, run?.id ?? "");
    await tick();
    expect(w.sorts.at(-1)).toEqual({ taskId: run?.id, verdict: "routine", rule: "bot" });
    expect(w.tasks.get(run?.id ?? "")?.status).toBe("done");
    expect(await chatLines(w)).toEqual([
      ["rule", "Sweep yesterday's learner sessions."],
      ["bot", "No learner got stuck yesterday."],
    ]);
  });

  it("wakes the first mate for a run that asks it to act, and keeps the run open", async () => {
    const w = world();
    const rule = w.scheduler.create(
      { kind: "every", minutes: 30 },
      "Check the quiz.",
      true,
      "Quiz check",
    );
    w.bots.edit({ ...INSIGHTS, rules: [rule.id] });
    w.scheduler.tick((rule.nextFire ?? 0) + 1_000);
    await tick();
    const [run] = botTasks(w);
    w.specs[0]?.onReport?.("The quiz's back button skips a question.", undefined, {
      needsFirstmate: "File a fix for the fractions quiz's back button in the Tiwtor project.",
    });
    await tick();
    expect(w.sorts.at(-1)).toEqual({
      taskId: run?.id,
      verdict: "captain",
      rule: "needs-firstmate",
    });
    expect(w.ops.at(-1)).toContain("File a fix for the fractions quiz's back button");
    expect((await chatLines(w)).at(-1)).toEqual([
      "bot",
      "The quiz's back button skips a question.",
    ]);
    await endTurn(w.crewmate, run?.id ?? "");
    expect(w.tasks.get(run?.id ?? "")?.status).not.toBe("done");
  });

  it("goes to the first mate as before once its bot is removed", () => {
    const w = world();
    const rule = w.scheduler.create(
      { kind: "every", minutes: 30 },
      "Check the quiz.",
      true,
      "Quiz check",
    );
    w.bots.edit({ ...INSIGHTS, rules: [rule.id] });
    expect(w.bots.remove("insights")).toEqual({ text: "Removed the bot Insights." });
    w.scheduler.tick((rule.nextFire ?? 0) + 1_000);
    expect(w.fired).toEqual(["Check the quiz."]);
    expect(botTasks(w)).toEqual([]);
  });

  it("files every firing as a run of its own, each waiting on the one before", async () => {
    const w = world();
    const rule = w.scheduler.create(
      { kind: "every", minutes: 30 },
      "Sweep the last half hour.",
      true,
      "Half-hourly sweep",
    );
    w.bots.edit({ ...INSIGHTS, rules: [rule.id] });
    const due = rule.nextFire ?? 0;
    // The second firing comes while the first run has not started yet.
    w.scheduler.tick(due + 1_000);
    w.scheduler.tick(due + 30 * 60 * 1000 + 1_000);
    const runs = botTasks(w);
    expect(runs).toHaveLength(2);
    expect(
      w.scheduler
        .history(rule.id)
        .map((entry) => entry.tasks)
        .sort(),
    ).toEqual(runs.map((run) => [run.id]).sort());
    expect(w.tasks.graph.blockers(runs[1]?.id ?? "").map((task) => task.id)).toEqual([runs[0]?.id]);
    expect(w.fired).toEqual([]);
  });

  it("gives a run the rule's events and their Only if, as the first mate would have had them", async () => {
    const w = world();
    const rule = w.scheduler.create(
      { kind: "every", minutes: 30 },
      "Summarize the new issues.",
      true,
      "New issues",
    );
    w.bots.edit({ ...INSIGHTS, rules: [rule.id] });
    const run = w.bots.take({ id: rule.id, name: "New issues" }, 1, () => ({
      facts: {
        kind: "scheduled",
        prompt: "Summarize the new issues.",
        catchUp: false,
        rule: { id: rule.id, name: "New issues" },
        events: {
          integration: "GitHub",
          label: "issues opened",
          count: 2,
          onlyIf: "the issue is about a lesson",
        },
      },
    }));
    await vi.waitFor(() => expect(w.tasks.get(run ?? "")?.status).toBe("active"));
    const brief = w.crewmate.promptCalls[0] ?? "";
    expect(brief).toContain("issues opened in GitHub");
    expect(brief).toContain('"the issue is about a lesson"');
  });

  it("titles a run and a chat within a task title's room, whatever the bot and rule are called", async () => {
    const w = world();
    const bot = { ...INSIGHTS, name: "Learner insights for every Tiwtor lesson and level" };
    const rule = w.scheduler.create(
      { kind: "every", minutes: 30 },
      "Sweep.",
      true,
      "Daily sweep of yesterday's learner sessions",
    );
    w.bots.edit({ ...bot, rules: [rule.id] });
    w.scheduler.tick((rule.nextFire ?? 0) + 1_000);
    await w.bots.message({ bot: "insights", text: "Hello." });
    const titles = botTasks(w).map((task) => task.title);
    expect(titles).toHaveLength(2);
    for (const title of titles) {
      expect(title.length).toBeLessThanOrEqual(TASK_TITLE_MAX);
      expect(title.startsWith("Learner insights for every Tiwtor lesson")).toBe(true);
    }
    expect(w.fired).toEqual([]);
  });

  it("keeps a run open while it waits to check back on its work", async () => {
    const w = world();
    const rule = w.scheduler.create({ kind: "every", minutes: 30 }, "Check.", true, "Check");
    w.bots.edit({ ...INSIGHTS, rules: [rule.id] });
    w.scheduler.tick((rule.nextFire ?? 0) + 1_000);
    await vi.waitFor(() => expect(botTasks(w)[0]?.status).toBe("active"));
    const [run] = botTasks(w);
    w.specs[0]?.onReport?.("The export is still running.", undefined, {
      checkBack: { minutes: 20, waitingFor: "the session export" },
    });
    await endTurn(w.crewmate, run?.id ?? "");
    await tick();
    expect(w.sorts.at(-1)).toMatchObject({ taskId: run?.id, rule: "bot" });
    expect(w.tasks.get(run?.id ?? "")?.status).toBe("active");
    expect(w.bots.owns(run?.id ?? "")).toBe(true);
  });

  it("keeps a run open that waits on work nobody started, waking the first mate, and files the next firing behind it", async () => {
    const w = world();
    const rule = w.scheduler.create({ kind: "every", minutes: 30 }, "Check.", true, "Check");
    w.bots.edit({ ...INSIGHTS, rules: [rule.id] });
    const due = rule.nextFire ?? 0;
    w.scheduler.tick(due + 1_000);
    await vi.waitFor(() => expect(botTasks(w)[0]?.status).toBe("active"));
    const [first] = botTasks(w);
    const fix = seedTask(w.tasks, {
      id: "quiz-fix",
      title: "Fix the fractions quiz",
      status: "queued",
      startPolicy: "on-request",
    });
    const opsBefore = w.ops.length;
    w.specs[0]?.onReport?.("The sweep needs the quiz fix first.", undefined, {
      waitsOn: [fix.id],
    });
    await endTurn(w.crewmate, first?.id ?? "");
    await tick();
    expect(w.sorts.at(-1)).toEqual({
      taskId: first?.id,
      verdict: "captain",
      rule: "waits-unstarted",
    });
    expect(w.ops.length).toBeGreaterThan(opsBefore);
    expect(w.tasks.get(first?.id ?? "")?.status).toBe("active");
    expect(w.bots.owns(first?.id ?? "")).toBe(true);

    w.scheduler.tick(due + 30 * 60 * 1000 + 1_000);
    const second = botTasks(w).find((task) => task.id !== first?.id);
    expect(w.tasks.graph.blockers(second?.id ?? "").map((task) => task.id)).toContain(first?.id);
    expect(w.tasks.get(second?.id ?? "")?.status).toBe("open");
  });

  it("keeps a run open that waits only on work the captain stopped, asking no one to start it, and files the next firing behind it", async () => {
    const w = world();
    const rule = w.scheduler.create({ kind: "every", minutes: 30 }, "Check.", true, "Check");
    w.bots.edit({ ...INSIGHTS, rules: [rule.id] });
    const due = rule.nextFire ?? 0;
    w.scheduler.tick(due + 1_000);
    await vi.waitFor(() => expect(botTasks(w)[0]?.status).toBe("active"));
    const [first] = botTasks(w);
    const fix = seedTask(w.tasks, {
      id: "quiz-fix",
      title: "Fix the fractions quiz",
      status: "queued",
      startPolicy: "on-request",
    });
    expect(w.tasks.starts.declareCaptainStop(fix.id, "firstmate").ok).toBe(true);
    const opsBefore = w.ops.length;
    w.specs[0]?.onReport?.("The sweep needs the quiz fix first.", undefined, {
      waitsOn: [fix.id],
    });
    await endTurn(w.crewmate, first?.id ?? "");
    await tick();
    expect(w.sorts.at(-1)).toMatchObject({ taskId: first?.id, rule: "bot" });
    expect(w.ops.length).toBe(opsBefore);
    expect(w.tasks.starts.stoppedByCaptain(w.tasks.get(fix.id) ?? fix)).toBe(true);
    expect(w.tasks.get(first?.id ?? "")?.status).toBe("active");
    expect(w.bots.owns(first?.id ?? "")).toBe(true);

    w.scheduler.tick(due + 30 * 60 * 1000 + 1_000);
    const second = botTasks(w).find((task) => task.id !== first?.id);
    expect(w.tasks.graph.blockers(second?.id ?? "").map((task) => task.id)).toContain(first?.id);
    expect(w.tasks.get(second?.id ?? "")?.status).toBe("open");
  });

  it("refuses to open a run whose runbook was turned off after it was filed, naming the runbook", async () => {
    let states: Record<string, boolean> = {};
    const books = new Runbooks(
      fileURLToPath(new URL("../../../resources/runbooks", import.meta.url)),
      {
        getRunbookStates: () => states,
        setRunbookStates: (next) => {
          states = next;
        },
      },
    );
    const w = world({ runbooks: books }, "/captain/personal", {}, books);
    const rule = w.scheduler.create({ kind: "every", minutes: 30 }, "Practise.", true, "Practice");
    w.bots.edit({ ...INSIGHTS, runbook: "lessons", rules: [rule.id] });
    w.scheduler.tick((rule.nextFire ?? 0) + 1_000);
    const [run] = botTasks(w);
    expect(w.tasks.get(run?.id ?? "")?.prompt ?? "").toContain(
      "Your rules are the runbook lessons",
    );
    // Turned off before its session opens.
    books.set("lessons", false);
    await vi.waitFor(() =>
      expect(w.ops.join("\n")).toContain(
        "Insights could not start: its brief names the skill lessons of the runbook lessons, which a task on Studio is no longer served from that runbook.",
      ),
    );
    expect(w.crewmate.promptCalls).toEqual([]);
    expect(w.tasks.get(run?.id ?? "")?.status).toBe("open");
  });

  it("is refused a runbook that serves its computer no skill, and its runs go to the first mate once its runbook does not", () => {
    const skills: Record<string, string[]> = { "tiwtor-insights": ["tiwtor-insights"] };
    const w = world({}, "/captain/personal", skills);
    const rule = w.scheduler.create({ kind: "every", minutes: 30 }, "Check.", true, "Check");
    expect(() => w.bots.edit({ ...INSIGHTS, runbook: "release-watch" })).toThrow(
      "The runbook release-watch gives a task on Studio no skill",
    );
    expect(w.bots.list().bots).toEqual([]);
    w.bots.edit({ ...INSIGHTS, rules: [rule.id] });
    // The runbook is turned off after the bot was made.
    delete skills["tiwtor-insights"];
    w.scheduler.tick((rule.nextFire ?? 0) + 1_000);
    expect(botTasks(w)).toEqual([]);
    expect(w.fired).toEqual(["Check."]);
  });
});

describe("a bot's settings", () => {
  it("replace its chat when they change, closing the old one only once it has answered words it already took", async () => {
    const w = world({}, "/captain/personal");
    w.bots.edit(INSIGHTS);
    await w.bots.message({ bot: "insights", text: "Start with last week." });
    await tick();
    const [chat] = botTasks(w);
    expect(chat).toMatchObject({ status: "active", activity: "running" });
    // Taken by the running conversation, for its next turn.
    await w.bots.message({ bot: "insights", text: "Also the Welsh lessons." });
    expect(w.crewmate.steer.mock.calls.map(([text]) => String(text)).join("\n")).toContain(
      "Also the Welsh lessons.",
    );

    w.bots.edit({ id: "insights", memory: "bots/insights-2", computer: "mill-device" });
    await w.bots.retire();
    expect(w.tasks.get(chat?.id ?? "")?.status).toBe("active");
    expect(w.bots.owns(chat?.id ?? "")).toBe(true);

    // Its answer still posts to the chat, and then it closes.
    w.specs[0]?.onReport?.("Last week and the Welsh lessons: no drop-offs.");
    await endTurn(w.crewmate, chat?.id ?? "");
    await vi.waitFor(() => expect(w.tasks.get(chat?.id ?? "")?.status).toBe("done"));
    expect((await chatLines(w)).at(-1)).toEqual([
      "bot",
      "Last week and the Welsh lessons: no drop-offs.",
    ]);
    await vi.waitFor(() => expect(w.bots.owns(chat?.id ?? "")).toBe(false));

    await w.bots.message({ bot: "insights", text: "And now?" });
    const next = botTasks(w).find((task) => task.id !== chat?.id);
    expect(next?.shape?.runs_on_ask).toBe("mill-device");
    expect(w.tasks.get(next?.id ?? "")?.prompt ?? "").toContain("bots/insights-2");
  });

  it("keep a replaced chat and its card while the card awaits a choice, closing it once the card is answered", async () => {
    const w = world({}, "/captain/personal");
    w.bots.edit(INSIGHTS);
    await w.bots.message({
      bot: "insights",
      text: "Should the weekly review cover Welsh lessons?",
    });
    await tick();
    const [chat] = botTasks(w);
    const cardId = w.supervisor.cards.emitCrewmateCard(
      chat?.id ?? "",
      {
        id: "welsh-lessons",
        title: "Cover Welsh lessons in the weekly review?",
        body: "<p>Welsh lessons had 12 sessions last week.</p>",
        actions: [
          { id: "cover", label: "Cover them", default: true },
          { id: "skip", label: "Leave them out", declines: true },
        ],
      },
      chat?.title ?? "",
      "Scripted model",
      undefined,
      false,
    );
    w.specs[0]?.onReport?.("I asked on a card whether to cover Welsh lessons.");
    await endTurn(w.crewmate, chat?.id ?? "");
    await tick();

    w.bots.edit({ id: "insights", computer: "mill-device" });
    await w.bots.retire();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.tasks.get(chat?.id ?? "")?.status).toBe("active");
    expect(w.bots.owns(chat?.id ?? "")).toBe(true);
    expect(w.supervisor.cards.openCardsFor(chat?.id ?? "").map((card) => card.id)).toEqual([
      cardId,
    ]);

    w.supervisor.cards.close(cardId, { kind: "crewmate", taskId: chat?.id ?? "" });
    await w.bots.retire();
    expect(w.tasks.get(chat?.id ?? "")?.status).toBe("done");
    expect(w.bots.owns(chat?.id ?? "")).toBe(false);
  });

  it("keeps a run already filed on the memory folder it was briefed with, at the paths its report names", async () => {
    const w = world({}, "/captain/personal");
    const rule = w.scheduler.create({ kind: "every", minutes: 30 }, "Sweep.", true, "Sweep");
    w.bots.edit({ ...INSIGHTS, rules: [rule.id] });
    w.scheduler.tick((rule.nextFire ?? 0) + 1_000);
    const [run] = botTasks(w);
    w.bots.edit({ id: "insights", memory: "bots/insights-2" });

    const dir = scratchDir("infinitary-bots-handover-");
    const hand = (name: string, text: string) => {
      const bytes = Buffer.from(text);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const file = handoverFileName(name, sha256);
      writeFileSync(join(dir, file), bytes);
      return { file, size: bytes.length, sha256 };
    };
    const list = (entries: { path: string; file: string }[]) =>
      hand("memory.json", JSON.stringify(entries));
    const draft = hand("w50 draft.md", "Week 50: quiz drop-offs.\n");
    await w.bots.takeBack(run?.id ?? "", dir, [
      list([{ path: "weekly notes/w50--draft.md", file: "w50 draft.md" }]),
      draft,
    ]);
    expect(w.saved.map((save) => save.paths)).toEqual([
      ["bots/insights/weekly notes/w50--draft.md"],
    ]);

    // Two handed files of one name cannot be told apart, so neither is saved.
    await expect(
      w.bots.takeBack(run?.id ?? "", dir, [
        list([{ path: "a.md", file: "notes.md" }]),
        hand("notes.md", "Monday.\n"),
        hand("notes.md", "Tuesday.\n"),
      ]),
    ).rejects.toThrow(
      "Your report hands more than one file named notes.md; give each its own name.",
    );
    await expect(
      w.bots.takeBack(run?.id ?? "", dir, [
        list([{ path: "../elsewhere.md", file: "w50 draft.md" }]),
        draft,
      ]),
    ).rejects.toThrow("../elsewhere.md is not a path inside your memory folder");
    expect(w.saved).toHaveLength(1);
  });
});

describe("a bot's page", () => {
  it("shows no memory for a folder that links out of the personal workspace", async () => {
    const root = scratchDir("infinitary-bots-page-");
    const workspace = join(root, "personal");
    const outside = join(root, "elsewhere");
    mkdirSync(join(workspace, "bots"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secrets.md"), "not the bot's\n");
    symlinkSync(outside, join(workspace, "bots", "insights"));
    const w = world({}, workspace);
    w.bots.edit(INSIGHTS);
    const page = await w.bots.page({ id: "insights", file: "secrets.md" });
    expect(page.memory).toEqual({ state: "missing", files: [] });
  });
});
