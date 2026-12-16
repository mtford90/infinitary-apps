/**
 * A bot's run on a paired computer handing its memory back (docs/bots.md,
 * "Memory"): the approved Bots plan's run, filed on the bot's computer
 * through the real home and a real computer joined to it
 * (`tests/helpers/placedWorld.ts`), whose crewmate reports its files from
 * there; they cross the connection and land in the real personal workspace
 * and its git history.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { disposeRuntimes, harness } from "../../../tests/helpers/personalExtensionsHarness";
import {
  api,
  heldForUpdateNow,
  model,
  placedWorldHooks,
  said,
  world,
} from "../../../tests/helpers/placedWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { Scheduler } from "../orchestrator/scheduler";
import { PersonalExtensions } from "../personal/personalExtensions";
import { ScheduleStore } from "../storage/scheduleStore";
import type { Bots } from "./bots";
import { startHomeBots } from "./homeBots";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Real git on both computers and the real panel process (docs/test-cohorts.md).
vi.setConfig({ testTimeout: 25_000 });
placedWorldHooks({ now: () => Date.now(), reset: () => {} });

const started: { bots: Bots; personal: PersonalExtensions }[] = [];
afterEach(() => {
  heldForUpdateNow.clear();
  for (const { bots, personal } of started.splice(0)) {
    bots.dispose();
    personal.dispose();
  }
  disposeRuntimes();
});

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();

/**
 * A home with a computer joined to it, a real personal workspace and a bot
 * that runs there, whose crewmate writes `files` in a folder of its own on
 * that computer and reports them with `text`. `held` has that computer take
 * no new work until it is updated when the rule fires.
 */
async function pairedRun(
  text: string,
  files: Record<string, string | Buffer>,
  options: { held?: boolean } = {},
) {
  const at = await world();
  if (options.held) heldForUpdateNow.add(at.deviceId);
  const home = at.home();
  const p = await harness();
  const personal = await PersonalExtensions.start({ ...p, watch: false });
  const scheduler = new Scheduler({
    store: new ScheduleStore(home.db),
    notify: () => {},
    broadcastEvent: () => {},
  });
  const bots = startHomeBots({
    userData: scratchDir("infinitary-bots-"),
    now: () => Date.now(),
    broadcastEvent: () => {},
    computers: { list: () => [{ id: at.deviceId, name: "mill" }] },
    runbooks: { crewSkillsOf: () => ["tiwtor-insights"] },
    policyOf: () => ({ disablePersonalResources: false }),
    homeName: () => "Studio",
    tasks: home.tasks,
    supervisor: home.supervisor,
    scheduler,
    personal,
  });
  bots.start();
  started.push({ bots, personal });
  const written = scratchDir("infinitary-bots-there-");
  const paths = Object.entries(files).map(([name, bytes]) => {
    writeFileSync(join(written, name), bytes);
    return join(written, name);
  });
  model([{ tools: [{ name: "report", args: { text, files: paths } }] }, { text: "Reported." }]);
  const rule = scheduler.create({ kind: "every", minutes: 30 }, "Sweep.", true, "Daily sweep");
  bots.edit({
    id: "insights",
    name: "Insights",
    purpose: "Watch how learners use Tiwtor and say what changed.",
    runbook: "tiwtor-insights",
    memory: "bots/insights",
    computer: at.deviceId,
    rules: [rule.id],
  });
  const before = git(p.workspaceDir, "rev-parse", "HEAD");
  scheduler.tick((rule.nextFire ?? 0) + 1_000);
  const run = home.tasks.list().find((task) => bots.owns(task.id));
  if (!run) throw new Error("the rule filed no run for its bot");
  return { at, home, bots, workspace: p.workspaceDir, run, before };
}

describe("a bot's run on a paired computer", () => {
  it("runs there and saves the memory files its report hands back at the paths it named, committed alone", async () => {
    const w = await pairedRun("Week 50 written down.", {
      "memory.json": JSON.stringify([
        { path: "weekly notes/w50--draft.md", file: "w50 draft.md" },
        { path: "findings.md", file: "findings.md" },
      ]),
      "w50 draft.md": "Week 50: 3 learners stopped at the fractions quiz.\n",
      "findings.md": "The fractions quiz loses learners.\n",
    });

    await expect.poll(() => w.home.tasks.get(w.run.id)?.status, { timeout: 15_000 }).toBe("done");
    expect(w.home.tasks.get(w.run.id)?.deviceId).toBe(w.at.deviceId);
    expect(
      readFileSync(join(w.workspace, "bots/insights/weekly notes/w50--draft.md"), "utf8"),
    ).toBe("Week 50: 3 learners stopped at the fractions quiz.\n");
    expect(readFileSync(join(w.workspace, "bots/insights/findings.md"), "utf8")).toBe(
      "The fractions quiz loses learners.\n",
    );
    expect(git(w.workspace, "rev-list", "--count", `${w.before}..HEAD`)).toBe("1");
    expect(git(w.workspace, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual(
      ["bots/insights/findings.md", "bots/insights/weekly notes/w50--draft.md"],
    );
    // The subject stays within a commit subject's width, naming the bot and its task; the body lists the paths.
    expect(git(w.workspace, "log", "-1", "--format=%s")).toMatch(
      /Insights saved its memory \([A-Z]+-\d+\)$/,
    );
    expect(git(w.workspace, "log", "-1", "--format=%b")).toBe(
      "bots/insights/weekly notes/w50--draft.md\nbots/insights/findings.md",
    );
    expect((await w.bots.page({ id: "insights" })).chat.at(-1)).toMatchObject({
      from: "bot",
      text: expect.stringContaining("Week 50 written down."),
    });
  });

  // A fork worker whose update this Mac has not acknowledged takes no new
  // work (docs/fork-stable-sync.md); a bot's run for it keeps its place there.
  it("waits on its computer while that computer takes no new work until updated, then runs there and saves its memory", async () => {
    const asked = api.requests.length;
    const w = await pairedRun(
      "Week 51 written down.",
      {
        "memory.json": JSON.stringify([{ path: "findings.md", file: "findings.md" }]),
        "findings.md": "Week 51: the Welsh lesson kept every learner.\n",
      },
      { held: true },
    );

    await expect
      .poll(() => w.home.tasks.get(w.run.id)?.deviceId, { timeout: 15_000 })
      .toBe(w.at.deviceId);
    await w.home.supervisor.watch.sweepGates(Date.now());
    const held = w.home.tasks.get(w.run.id);
    expect(held?.status).toBe("open");
    expect(held && w.home.supervisor.placement.taskPlace(held)).toMatchObject({ noNewWork: true });
    expect(api.requests).toHaveLength(asked);
    expect(existsSync(join(w.workspace, "bots/insights/findings.md"))).toBe(false);
    expect(git(w.workspace, "rev-parse", "HEAD")).toBe(w.before);

    heldForUpdateNow.delete(w.at.deviceId);
    await w.home.supervisor.watch.sweepGates(Date.now());

    await expect.poll(() => w.home.tasks.get(w.run.id)?.status, { timeout: 15_000 }).toBe("done");
    expect(w.home.tasks.get(w.run.id)?.deviceId).toBe(w.at.deviceId);
    expect(readFileSync(join(w.workspace, "bots/insights/findings.md"), "utf8")).toBe(
      "Week 51: the Welsh lesson kept every learner.\n",
    );
    expect(git(w.workspace, "rev-list", "--count", `${w.before}..HEAD`)).toBe("1");
  });

  it("refuses a report that names one path twice, and saves nothing", async () => {
    const w = await pairedRun("Two drafts.", {
      "memory.json": JSON.stringify([
        { path: "findings.md", file: "monday.md" },
        { path: "findings.md", file: "tuesday.md" },
      ]),
      "monday.md": "Monday.\n",
      "tuesday.md": "Tuesday.\n",
    });

    // The refusal is the report tool's answer to the crewmate there.
    await expect
      .poll(() => said(api.requests.at(-1)), { timeout: 15_000 })
      .toContain("findings.md is named more than once in memory.json.");
    expect(existsSync(join(w.workspace, "bots/insights/findings.md"))).toBe(false);
    expect(git(w.workspace, "rev-parse", "HEAD")).toBe(w.before);
  });
});
