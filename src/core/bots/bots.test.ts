/**
 * Bots as the crew runs them (docs/bots.md): the approved Bots plan's chat,
 * runs from a rule, hand-offs to the first mate and memory, each played
 * through the real crew supervisor, task record, report sort and Scheduler,
 * with a scripted crewmate in the model's place.
 */

import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ACTIONS } from "@shared/actions";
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
import { ScheduleStore } from "../storage/scheduleStore";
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
    runbooks: { crewSkillsOf: (id) => skills[id] ?? [] },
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

  it("passes the first mate's words on as its own, and refuses a bot that is not there, naming the bots", async () => {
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
    // The catalog line marks who sent the words by the actor the dispatcher
    // heard, whatever the request claims.
    await dispatch(
      "inf:bots:message",
      [
        {
          bot: "insights",
          text: "The captain asks for a look at the Welsh lessons.",
          from: "captain",
        },
      ],
      {
        kind: "firstmate",
        wake: "captain",
        action: "bot-message",
        evidence: "The captain asked for the Welsh lessons to be checked.",
      },
    );
    // The first mate's pass leaves one feed line; the captain's own words leave none.
    const heard = { bot: "insights", text: "Look again.", from: "firstmate" as const };
    expect(
      ACTIONS["bot-message"].trailOf?.([heard], { text: "Told Insights." }, undefined),
    ).toEqual({
      text: "Told Insights.",
    });
    expect(
      ACTIONS["bot-message"].trailOf?.(
        [{ ...heard, from: "captain" }],
        { text: "Told Insights." },
        undefined,
      ),
    ).toBeNull();
    await tick();
    const brief = w.crewmate.promptCalls[0] ?? "";
    expect(brief).toContain(
      "The first mate passes this on to you: The captain asks for a look at the Welsh lessons.",
    );
    expect((await chatLines(w))[0]).toEqual([
      "firstmate",
      "The captain asks for a look at the Welsh lessons.",
    ]);

    await expect(w.bots.message({ bot: "triage", text: "Hello" })).rejects.toThrow(
      "No bot has the id triage. The bots are insights (Insights).",
    );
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
  it("ends its chat when they change, so the next words start one briefed as it is now, and a run already filed keeps its memory folder", async () => {
    const w = world({}, "/captain/personal");
    const rule = w.scheduler.create({ kind: "every", minutes: 30 }, "Sweep.", true, "Sweep");
    w.bots.edit({ ...INSIGHTS, rules: [rule.id] });
    await w.bots.message({ bot: "insights", text: "Start with last week." });
    await tick();
    const [chat] = botTasks(w);
    w.scheduler.tick((rule.nextFire ?? 0) + 1_000);
    const run = botTasks(w).find((task) => task.id !== chat?.id);

    w.bots.edit({ id: "insights", memory: "bots/insights-2", computer: "mill-device" });
    await vi.waitFor(() => expect(w.tasks.get(chat?.id ?? "")?.status).toBe("done"));

    const dir = scratchDir("infinitary-bots-handover-");
    const bytes = Buffer.from("Week 50: quiz drop-offs.\n");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const file = `${sha256.slice(0, 16)}-memory--weekly--w50.md`;
    writeFileSync(join(dir, file), bytes);
    await w.bots.takeBack(run?.id ?? "", dir, [{ file, size: bytes.length, sha256 }]);
    expect(w.saved.map((save) => save.paths)).toEqual([["bots/insights/weekly/w50.md"]]);

    await w.bots.message({ bot: "insights", text: "And now?" });
    const next = botTasks(w).find((task) => task.id !== chat?.id && task.id !== run?.id);
    expect(next?.shape?.runs_on_ask).toBe("mill-device");
    expect(w.tasks.get(next?.id ?? "")?.prompt ?? "").toContain("bots/insights-2");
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
