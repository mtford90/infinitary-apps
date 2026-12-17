import { app, type BrowserWindow, powerMonitor, session } from "electron";
import { hostPlatformProfile } from "../../core/platform";
import { holdDockHidden } from "../host/electronHost";
import { taskBrowserUserAgents } from "../host/taskBrowserRequestIdentity";
import { endForGood, endsForGood } from "../programEnd";
import { appWindows, openMainWindows, personWindows } from "../windows";
import { LivePageLifetime } from "./lifetime";
import { pageOrders } from "./pageOrders";
import { LivePages } from "./registry";

/** Where a source build's journey finds the window program's live pages (`LIVE_PAGES_TRIAL`). */
export const LIVE_PAGES_TRIAL = Symbol.for("infinitary.livePages");

/** What a source build's journey reaches through `LIVE_PAGES_TRIAL`. */
export type LivePagesTrial = WindowProgramLivePages & {
  appWindows: () => BrowserWindow[];
  personWindows: () => BrowserWindow[];
  /** Each page's ready and gone, in order, and each browser's session as it ended. */
  heard: string[];
};

export type WindowProgramLivePages = {
  readonly pages: LivePages;
  readonly lifetime: LivePageLifetime;
  readonly order: ReturnType<typeof pageOrders>;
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
  const heard: string[] = [];
  const eligible = (win: BrowserWindow) =>
    options.unseenRun || (win.isVisible() && !win.isMinimized());
  const pages = new LivePages({
    eligible,
    fromPartition: (partition) => session.fromPartition(partition),
    emptied: () => lifetime?.emptied(),
    ...(options.trial
      ? {
          // i18n-exempt: a source build journey's record, read by no person in the app
          ready: (page: string) => heard.push(`ready ${page}`),
          // i18n-exempt: a source build journey's record, read by no person in the app
          gone: (page: string, why: string) => heard.push(`gone ${page} ${why}`),
          sessionEnded: (browser: string, partition: string, problems: string[]) =>
            heard.push(`session-ended ${browser} ${partition} ${problems.length}`),
        }
      : {}),
  });
  lifetime = new LivePageLifetime({
    live: () => pages.size(),
    endsForGood,
    park: () => pages.parkAll(),
    hideWindows: () => unseen(() => held.relaunched(), options.reopen),
    holdDock: holdDockHidden,
    quit: () => app.quit(),
  });
  const held = lifetime;
  // First among the program's own listeners, so a held quit is decided before any disposes.
  app.prependListener("before-quit", (event) => held.beforeQuit(event));
  app.prependListener("second-instance", () => held.relaunched());
  app.prependListener("activate", () => held.relaunched());
  // On Linux a shutdown listener alone makes Electron take a lock that delays
  // the system's shutdown, so the program listens only where a live page can
  // open: on a Mac, or in a source build's journey.
  if (hostPlatformProfile().mac || options.trial)
    powerMonitor.on("shutdown", () => endForGood("shutdown"));
  const order = pageOrders(
    pages,
    () => taskBrowserUserAgents(app.userAgentFallback).electron,
    () => (options.trial || hostPlatformProfile().mac) && openMainWindows().some(eligible),
  );
  if (options.trial) {
    const trial: LivePagesTrial = {
      pages,
      lifetime: held,
      order,
      appWindows,
      personWindows,
      heard,
    };
    (globalThis as Record<symbol, unknown>)[LIVE_PAGES_TRIAL] = trial;
  }
  return { pages, lifetime: held, order };
}

/**
 * Hides every app window and keeps them hidden while a quit is held: a show
 * the app asks of one, such as the card overlay's at its key, is held back,
 * and a main window the app's own ways back show (a launch, the Dock, the
 * tray icon, a notification) ends the hold as a launch does. Answers what
 * brings the person back: the main window's own reopen, which shows a
 * hidden main window or opens one.
 */
function unseen(reopened: () => void, reopen: () => void): () => void {
  const held = new Map<BrowserWindow, () => void>();
  const hold = (win: BrowserWindow): void => {
    if (held.has(win) || win.isDestroyed()) return;
    const own = { show: win.show.bind(win), showInactive: win.showInactive.bind(win) };
    // A window made while it waits is marked as a task's browser or a page's
    // owner only once made, so whether it is the app's is read at each show:
    // one that is not shows as asked.
    const asked = (how: keyof typeof own) => (): void => {
      if (!appWindows().includes(win)) own[how]();
      else if (openMainWindows().includes(win)) reopened();
    };
    // Electron on a Mac says "show" only once macOS reports the window
    // visible, late or never for a window another covers, so a show is held
    // back where it is asked; the event stays for one that comes another way.
    const shown = (): void => {
      if (!appWindows().includes(win)) return;
      if (openMainWindows().includes(win)) reopened();
      else if (!win.isDestroyed()) win.hide();
    };
    // A window that closes while it waits, such as a helper's, is let go then, not at the end.
    const closed = (): void => {
      held.get(win)?.();
      held.delete(win);
    };
    win.show = asked("show");
    win.showInactive = asked("showInactive");
    win.on("show", shown);
    win.once("closed", closed);
    held.set(win, () => {
      Reflect.deleteProperty(win, "show");
      Reflect.deleteProperty(win, "showInactive");
      win.off("show", shown);
      win.off("closed", closed);
    });
  };
  const created = (_event: unknown, win: BrowserWindow): void => hold(win);
  for (const win of appWindows()) {
    if (win.isDestroyed()) continue;
    if (win.isVisible()) win.hide();
    hold(win);
  }
  app.on("browser-window-created", created);
  return () => {
    app.off("browser-window-created", created);
    for (const letGo of held.values()) letGo();
    held.clear();
    reopen();
  };
}
