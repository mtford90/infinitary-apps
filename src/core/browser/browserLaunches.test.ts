import type { FmEvent } from "@shared/events";
import { describe, expect, it } from "vitest";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { BrowserLaunches, LAUNCH_ASK_MS, type LaunchBrowsers } from "./browserLaunches";

/**
 * Open browser and the first mate's asked launch (docs/task-browser.md,
 * "A browser you open"), over a real task record and stand-in browsers. The
 * captain's approved plan: each launch files one ordinary short task that
 * holds the browser, with no checkout and no crewmate, and closes it when the
 * browser ends; a refusal, or a browser that does not open, files nothing;
 * the first mate's ask opens a browser only through this computer's own
 * window, in time, and never hears a page.
 */

const FULL =
  "This computer already runs as many task browsers as it can. Stop one, then open a browser again.";

function setup(options: { refusal?: string; fails?: boolean; starting?: Promise<void> } = {}) {
  const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true, now: () => 1_000 });
  let open: string | undefined;
  const launched: string[] = [];
  const browsers: LaunchBrowsers = {
    launchRefusal: () => options.refusal,
    launchedOpen: () => open,
    launch: async (taskId) => {
      launched.push(taskId);
      await options.starting;
      if (options.fails)
        return { ok: false, text: "Infinitary could not open a browser right now." };
      open = taskId;
      return { ok: true, handle: { session: "s", generation: 1 } };
    },
  };
  const broadcast: FmEvent[] = [];
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = [];
  let ids = 0;
  const launches = new BrowserLaunches({
    browsers: () => browsers,
    capture: tasks.capture,
    broadcast: (event) => broadcast.push(event),
    timer: (ms, fn) => {
      const entry = { ms, fn, cancelled: false };
      timers.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    newId: () => `b${++ids}`,
  });
  const fire = () => {
    for (const entry of timers.splice(0)) if (!entry.cancelled) entry.fn();
  };
  const asked = () => {
    const last = broadcast.at(-1);
    if (last?.type !== "browser_launch_asked") throw new Error("nothing was asked");
    return last.ask;
  };
  return { tasks, launches, launched, broadcast, fire, asked, timers };
}

describe("Open browser files one short task that holds the browser", () => {
  it("files an active operation task with one note and no page, and opens its browser", async () => {
    const { tasks, launches, launched } = setup();
    expect(await launches.launch({ title: "Browser" })).toEqual({ ok: true, taskId: "b1" });
    expect(launched).toEqual(["b1"]);
    expect(tasks.get("b1")).toMatchObject({
      kind: "operation",
      title: "Browser",
      status: "active",
      repoId: null,
    });
    expect(tasks.timeline("b1").map(({ kind, actor, text }) => ({ kind, actor, text }))).toEqual([
      expect.objectContaining({ kind: "created", actor: "captain" }),
      {
        kind: "note",
        actor: "captain",
        text: "You opened a browser of your own. Its pages stay out of this record.",
      },
    ]);
  });

  it("shows the browser already open on a second launch, filing nothing", async () => {
    const { tasks, launches, launched } = setup();
    await launches.launch({ title: "Browser" });
    expect(await launches.launch({ title: "Browser" })).toEqual({ ok: true, taskId: "b1" });
    expect(launched).toEqual(["b1"]);
    expect(tasks.get("b2")).toBeUndefined();
  });

  it("opens one browser and files one task for two launches that overlap", async () => {
    let started = () => {};
    const starting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { tasks, launches, launched } = setup({ starting });
    const first = launches.launch({ title: "Browser" });
    const second = launches.launch({ title: "Browser" });
    started();
    expect(await Promise.all([first, second])).toEqual([
      { ok: true, taskId: "b1" },
      { ok: true, taskId: "b1" },
    ]);
    expect(launched).toEqual(["b1"]);
    expect(tasks.listActive().map((task) => task.id)).toEqual(["b1"]);
  });

  it("files nothing when the limit refuses, and says why", async () => {
    const { tasks, launches, launched } = setup({ refusal: FULL });
    expect(await launches.launch({ title: "Browser" })).toEqual({ ok: false, text: FULL });
    expect(launched).toEqual([]);
    expect(tasks.listActive()).toEqual([]);
  });

  it("files nothing when the browser does not open", async () => {
    const { tasks, launches } = setup({ fails: true });
    expect(await launches.launch({ title: "Browser" })).toEqual({
      ok: false,
      text: "Infinitary could not open a browser right now.",
    });
    expect(tasks.get("b1")).toBeUndefined();
  });

  it("closes, at a start, every task a quit or a crash left holding a browser, and no other", async () => {
    const { tasks, launches } = setup();
    await launches.launch({ title: "Browser" });
    seedTask(tasks, { id: "op", kind: "operation", title: "Update the app", status: "running" });
    launches.closeLeftOvers();
    expect(tasks.get("b1")?.status).toBe("done");
    expect(tasks.get("op")?.status).toBe("active");
  });
});

describe("the first mate's ask opens a browser only through this computer's window", () => {
  it("asks every window by id alone, and the window's launch answers it, filed as the first mate's", async () => {
    const { tasks, launches, broadcast, asked } = setup();
    const answer = launches.ask();
    expect(broadcast).toEqual([{ type: "browser_launch_asked", ask: expect.any(String) }]);
    expect(await launches.launch({ title: "Browser", ask: asked() })).toEqual({
      ok: true,
      taskId: "b1",
    });
    expect((await answer).text).toBe(
      "Opened a browser of the captain's own in the window on your computer. Neither you nor any crewmate can read or drive it; you hear only what the captain writes to you.",
    );
    expect(tasks.timeline("b1").at(-1)?.actor).toBe("firstmate");
  });

  it("hands the asked address to the window alone, never in the broadcast, and tells no page outcome", async () => {
    const { launches, broadcast, asked } = setup();
    const answer = launches.ask("https://online.bank.example/accounts");
    expect(JSON.stringify(broadcast)).not.toContain("bank.example");
    expect(await launches.launch({ title: "Browser", ask: asked() })).toEqual({
      ok: true,
      taskId: "b1",
      address: "https://online.bank.example/accounts",
    });
    expect((await answer).text).toContain("you are not told whether the page loaded");
  });

  it("answers in words when the window is busy or not on screen, filing nothing", async () => {
    const { tasks, launches, asked } = setup();
    const busy = launches.ask();
    await launches.launch({ title: "Browser", ask: asked(), refused: "busy" });
    await expect(busy).rejects.toThrow(/has a dialog or command search open/);
    const away = launches.ask();
    await launches.launch({ title: "Browser", ask: asked(), refused: "away" });
    await expect(away).rejects.toThrow(/is not on screen/);
    expect(tasks.listActive()).toEqual([]);
  });

  it("answers that no window opened it once its wait ends, and opens nothing for a late answer", async () => {
    const { tasks, launches, asked, timers, fire } = setup();
    const answer = launches.ask();
    const id = asked();
    expect(timers.map((entry) => entry.ms)).toEqual([LAUNCH_ASK_MS]);
    fire();
    await expect(answer).rejects.toThrow(/Infinitary's window is not open on your computer/);
    expect(await launches.launch({ title: "Browser", ask: id })).toEqual({
      ok: false,
      text: "The first mate's ask to open a browser ended before this window answered it. Choose Open browser in command search instead.",
    });
    expect(tasks.listActive()).toEqual([]);
  });

  it("is refused at once by the limit, asking no window", async () => {
    const { launches, broadcast } = setup({ refusal: FULL });
    await expect(launches.ask()).rejects.toThrow(`No browser opened: ${FULL}`);
    expect(broadcast).toEqual([]);
  });

  it("brings the captain's open browser forward instead of opening another", async () => {
    const { launches, asked, launched } = setup();
    await launches.launch({ title: "Browser" });
    const answer = launches.ask();
    expect(await launches.launch({ title: "Browser", ask: asked() })).toEqual({
      ok: true,
      taskId: "b1",
    });
    expect((await answer).text).toContain("was already open");
    expect(launched).toEqual(["b1"]);
  });
});
