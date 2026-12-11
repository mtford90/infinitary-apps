import { app, type BrowserWindow, powerMonitor, session } from "electron";
import { holdDockHidden } from "../host/electronHost";
import { endForGood, endsForGood } from "../programEnd";
import { appWindows, personWindows } from "../windows";
import { LivePageLifetime } from "./lifetime";
import { LivePages } from "./registry";

/** Where a source build's journey finds the window program's live pages (`LIVE_PAGES_TRIAL`). */
export const LIVE_PAGES_TRIAL = Symbol.for("infinitary.livePages");

/** What a source build's journey reaches through `LIVE_PAGES_TRIAL`. */
export type LivePagesTrial = WindowProgramLivePages & {
  appWindows: () => BrowserWindow[];
  personWindows: () => BrowserWindow[];
};

export type WindowProgramLivePages = {
  readonly pages: LivePages;
  readonly lifetime: LivePageLifetime;
};

/**
 * The window program's live pages and how they outlast its window
 * (docs/task-browser.md, "A live page in the window"). Only the window
 * opened beside a command keeps them; nothing opens one yet but a source
 * build's journey, which `trial` lets reach them.
 */
export function startLivePages(options: {
  /** A run whose windows are never shown, as a journey's, where a hidden window still takes pages. */
  unseenRun: boolean;
  /** Opens a main window when none is left to bring back. */
  reopen: () => void;
  trial: boolean;
}): WindowProgramLivePages {
  let lifetime: LivePageLifetime | null = null;
  const pages = new LivePages({
    eligible: (win) => options.unseenRun || (win.isVisible() && !win.isMinimized()),
    fromPartition: (partition) => session.fromPartition(partition),
    emptied: () => lifetime?.emptied(),
  });
  lifetime = new LivePageLifetime({
    live: () => pages.size(),
    endsForGood,
    park: () => pages.parkAll(),
    hideWindows: () => {
      const shown: BrowserWindow[] = appWindows().filter(
        (win) => !win.isDestroyed() && win.isVisible(),
      );
      for (const win of shown) win.hide();
      return () => {
        for (const win of shown) if (!win.isDestroyed()) win.show();
        if (personWindows().length === 0) options.reopen();
      };
    },
    holdDock: holdDockHidden,
    quit: () => app.quit(),
  });
  const held = lifetime;
  // First among the program's own listeners, so a held quit is decided before any disposes.
  app.prependListener("before-quit", (event) => held.beforeQuit(event));
  app.prependListener("second-instance", () => held.relaunched());
  app.prependListener("activate", () => held.relaunched());
  powerMonitor.on("shutdown", () => endForGood("shutdown"));
  if (options.trial) {
    const trial: LivePagesTrial = { pages, lifetime: held, appWindows, personWindows };
    (globalThis as Record<symbol, unknown>)[LIVE_PAGES_TRIAL] = trial;
  }
  return { pages, lifetime: held };
}
