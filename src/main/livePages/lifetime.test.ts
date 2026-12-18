import { expect, it } from "vitest";
import type { BeforeQuitEvent } from "../lifecycle";
import { LivePageLifetime } from "./lifetime";

// Intent: INFI-68's plan for the window's live pages - a window-only quit keeps the window
// program, unseen, while live pages remain; a relaunch brings the same window back with the
// Dock restored; the last page ending ends it; a restart, update, reset or shutdown is never held.

function program(options: { pages: number; forGood?: boolean }) {
  const happened: string[] = [];
  let pages = options.pages;
  let forGood = options.forGood ?? false;
  const lifetime = new LivePageLifetime({
    live: () => pages,
    endsForGood: () => forGood,
    park: () => happened.push("park"),
    hideWindows: () => {
      happened.push("hide windows");
      return () => happened.push("show windows");
    },
    holdDock: (held) => happened.push(held ? "hide dock" : "restore dock"),
    quit: () => happened.push("quit"),
  });
  const quit = () => {
    let held = false;
    lifetime.beforeQuit({ preventDefault: () => (held = true) } satisfies BeforeQuitEvent);
    return held ? "held" : "goes on";
  };
  return {
    lifetime,
    happened,
    quit,
    endForGood: () => {
      forGood = true;
    },
    closeAll: () => {
      pages = 0;
      lifetime.emptied();
    },
  };
}

it("holds a person's quit while live pages remain, parking them and hiding the window and Dock icon", () => {
  const run = program({ pages: 2 });
  expect(run.quit()).toBe("held");
  expect(run.lifetime.holdsQuit()).toBe(true);
  expect(run.happened).toEqual(["park", "hide windows", "hide dock"]);
  // Another quit while it waits is held as well.
  expect(run.quit()).toBe("held");
  expect(run.happened).toEqual(["park", "hide windows", "hide dock"]);
});

it("lets a quit go on with no live page", () => {
  const run = program({ pages: 0 });
  expect(run.quit()).toBe("goes on");
  expect(run.lifetime.holdsQuit()).toBe(false);
  expect(run.happened).toEqual([]);
});

it("never holds a quit that ends the program for good, before or while it waits", () => {
  const ending = program({ pages: 1, forGood: true });
  expect(ending.quit()).toBe("goes on");
  expect(ending.happened).toEqual([]);

  const waiting = program({ pages: 1 });
  expect(waiting.quit()).toBe("held");
  waiting.endForGood();
  expect(waiting.quit()).toBe("goes on");
  expect(waiting.lifetime.holdsQuit()).toBe(false);
});

it("brings the same window back with the Dock restored on a launch while it waits, and only then", () => {
  const run = program({ pages: 1 });
  run.lifetime.relaunched();
  expect(run.happened).toEqual([]);

  run.quit();
  run.lifetime.relaunched();
  expect(run.happened).toEqual([
    "park",
    "hide windows",
    "hide dock",
    "restore dock",
    "show windows",
  ]);
  expect(run.lifetime.holdsQuit()).toBe(false);
  // Its pages stay: the next quit is held again.
  expect(run.quit()).toBe("held");
});

it("ends a waiting program when its last live page ends, and not one the person still uses", () => {
  const used = program({ pages: 1 });
  used.closeAll();
  expect(used.happened).toEqual([]);

  const waiting = program({ pages: 1 });
  waiting.quit();
  waiting.closeAll();
  expect(waiting.happened.at(-1)).toBe("quit");
  expect(waiting.lifetime.holdsQuit()).toBe(false);
  expect(waiting.quit()).toBe("goes on");
});
