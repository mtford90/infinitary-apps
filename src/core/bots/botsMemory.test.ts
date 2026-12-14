/**
 * A bot's run on a paired computer handing its memory back (docs/bots.md,
 * "Memory"): the approved Bots plan's run, filed on the bot's work computer
 * through the real crew supervisor, whose report hands files back into the
 * real personal workspace and its git history.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  setup,
  workComputer,
} from "../../../tests/helpers/crewHarness";
import { disposeRuntimes, harness } from "../../../tests/helpers/personalExtensionsHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { Scheduler } from "../orchestrator/scheduler";
import { crewmateHandoverDir } from "../paths";
import { PersonalExtensions } from "../personal/personalExtensions";
import { PI_CONTROL_PROFILE } from "../pi/controlProfile";
import { ScheduleStore } from "../storage/scheduleStore";
import { keepHandoverFiles } from "../tasks/handoverFiles";
import type { Bots } from "./bots";
import { startHomeBots } from "./homeBots";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Real git and the real panel process (docs/test-cohorts.md).
vi.setConfig({ testTimeout: 25_000 });
fakeCrewTimersEachTest();

const MILL = "mill-device";
const started: { bots: Bots; personal: PersonalExtensions }[] = [];
afterEach(() => {
  for (const { bots, personal } of started.splice(0)) {
    bots.dispose();
    personal.dispose();
  }
  disposeRuntimes();
});

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();

/** A home with a work computer named mill, a real personal workspace and a bot that runs on mill. */
async function pairedWorld() {
  const crewmate = fakeCrewmate();
  const work = scratchDir("infinitary-bots-mill-");
  const h = setup(crewmate, {
    machines: workComputer(MILL, "mill", {
      takesHandover: () => true,
      takesRepoless: () => true,
      signInWait: () => undefined,
      signInsOf: async () => undefined,
      cutOffOf: () => undefined,
      servingAccount: () => undefined,
      folders: () => ({
        work,
        sessions: join(work, "sessions"),
        evidence: join(work, "evidence"),
        temp: join(work, "temp"),
      }),
      prepare: async () => ({ cwd: work }),
      factories: () => ({
        pi: { backend: "pi", controlProfile: PI_CONTROL_PROFILE, open: async () => crewmate },
      }),
      install: async () => ({ outcome: "skipped" }),
    }),
  });
  const p = await harness();
  const personal = await PersonalExtensions.start({ ...p, watch: false });
  const scheduler = new Scheduler({
    store: new ScheduleStore(h.db),
    notify: () => {},
    broadcastEvent: (event) => h.events.push(event),
  });
  const bots = startHomeBots({
    userData: scratchDir("infinitary-bots-"),
    now: () => Date.now(),
    broadcastEvent: (event) => h.events.push(event),
    computers: { list: () => [{ id: MILL, name: "mill" }] },
    runbooks: { crewSkillsOf: () => ["tiwtor-insights"] },
    policyOf: () => ({ disablePersonalResources: false }),
    homeName: () => "Studio",
    tasks: h.tasks,
    supervisor: h.supervisor,
    scheduler,
    personal,
  });
  started.push({ bots, personal });
  const rule = scheduler.create({ kind: "every", minutes: 30 }, "Sweep.", true, "Daily sweep");
  bots.edit({
    id: "insights",
    name: "Insights",
    purpose: "Watch how learners use Tiwtor and say what changed.",
    runbook: "tiwtor-insights",
    memory: "bots/insights",
    computer: MILL,
    rules: [rule.id],
  });
  scheduler.tick((rule.nextFire ?? 0) + 1_000);
  const run = h.tasks.list().find((task) => bots.owns(task.id));
  if (!run) throw new Error("the rule filed no run for its bot");
  await vi.waitFor(() =>
    expect(h.tasks.get(run.id)).toMatchObject({ status: "active", activity: "running" }),
  );
  /** The crewmate on mill reports `files`, written in its temporary folder and kept as the home keeps them. */
  const report = async (text: string, files: Record<string, string | Buffer>) => {
    const temp = scratchDir("infinitary-bots-mill-temp-");
    const paths = Object.entries(files).map(([name, bytes]) => {
      writeFileSync(join(temp, name), bytes);
      return join(temp, name);
    });
    const kept = await keepHandoverFiles(paths, crewmateHandoverDir(h.paths, run.id));
    return h.specs[0]?.onReport?.(text, undefined, { files: kept });
  };
  return { ...h, crewmate, bots, personal, workspace: p.workspaceDir, run, report };
}

describe("a bot's run on a paired computer", () => {
  it("runs on the bot's computer and saves the memory files its report hands back into the workspace, committed alone", async () => {
    const w = await pairedWorld();
    expect(w.tasks.get(w.run.id)?.deviceId).toBe(MILL);
    expect(w.crewmate.promptCalls[0] ?? "").toContain("infinitary-files-axi ls home:");

    await w.report("Week 50 written down.", {
      "memory--weekly--w50.md": "Week 50: 3 learners stopped at the fractions quiz.\n",
    });

    expect(readFileSync(join(w.workspace, "bots/insights/weekly/w50.md"), "utf8")).toBe(
      "Week 50: 3 learners stopped at the fractions quiz.\n",
    );
    expect(git(w.workspace, "show", "--name-only", "--format=", "HEAD")).toBe(
      "bots/insights/weekly/w50.md",
    );
    expect(git(w.workspace, "log", "-1", "--format=%s")).toMatch(
      /Insights saved bots\/insights\/weekly\/w50\.md \([A-Z]+-\d+\)$/,
    );
  });

  it("refuses a report whose memory file is not text, and saves nothing", async () => {
    const w = await pairedWorld();
    const before = git(w.workspace, "rev-parse", "HEAD");

    await expect(
      w.report("A picture of the chart.", {
        "memory--chart.md": Buffer.from([0xff, 0xfe, 0x00, 0x81]),
      }),
    ).rejects.toThrow("chart.md is not plain text, so it was not saved to your memory folder.");

    expect(existsSync(join(w.workspace, "bots/insights/chart.md"))).toBe(false);
    expect(git(w.workspace, "rev-parse", "HEAD")).toBe(before);
  });
});
