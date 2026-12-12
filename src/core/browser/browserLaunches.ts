import { randomUUID } from "node:crypto";
import type { FmEvent } from "@shared/events";
import { inLanguage } from "@shared/i18n/current";
import { SOURCE_LANGUAGE } from "@shared/i18n/languages";
import * as m from "@shared/i18n/messages.generated";
import type { BrowserLaunch, BrowserLaunchResult } from "@shared/taskBrowser";
import type { HomeBrowsers } from "../placed/placedBrowsers";
import type { TaskCapture } from "../tasks/taskCapture";

/** The browsers a launch opens in: this computer's own. */
export type LaunchBrowsers = Pick<HomeBrowsers, "launchRefusal" | "launchedOpen" | "launch">;

/** How long the first mate's ask waits for this computer's window to answer it. */
export const LAUNCH_ASK_MS = 8_000;

// i18n-exempt: the first mate's tool answers below are served only to a model
export const ASK_WORDS = {
  opened:
    "Opened a browser of the captain's own in the window on your computer. Neither you nor any crewmate can read or drive it; you hear only what the captain writes to you.",
  openedAt:
    "Opened a browser of the captain's own in the window on your computer, with the address you gave in its address field. Neither you nor any crewmate can read or drive it, and you are not told whether the page loaded; you hear only what the captain writes to you.",
  again:
    "The captain's own browser was already open in the window on your computer, so it came to the front.",
  busy: "No browser opened: the captain's window on your computer has a dialog or command search open. Ask again once they have closed it, or tell them to choose Open browser in command search.",
  away: "No browser opened: Infinitary's window on your computer is not on screen, so the captain would not see it. Tell them to bring it forward and choose Open browser in command search.",
  noWindow:
    "No browser opened: Infinitary's window is not open on your computer. Tell the captain to open it and choose Open browser in command search.",
  refused: (why: string) => `No browser opened: ${why}`,
} as const;

/**
 * What one launch opened: the browser's task, `again` when it was already
 * open, or the refusal in the captain's words and, `served`, the first mate's.
 */
type Opened =
  | { ok: true; taskId: string; again?: true }
  | { ok: false; text: string; served: string };

/** The first mate's asked launch, waiting for the window to answer it by its id. */
type Ask = {
  address?: string;
  answer: (said: { text: string } | Error) => void;
  cancel: () => void;
};

const defaultTimer = (ms: number, fn: () => void): (() => void) => {
  const handle = setTimeout(fn, ms);
  handle.unref?.();
  return () => clearTimeout(handle);
};

/**
 * The captain's Open browser (docs/task-browser.md, "A browser you open"):
 * the one way a browser of the captain's own opens on this computer, from
 * the window's command or the first mate's asked launch, which the window
 * answers. Each launch opens a blank page the captain holds from the start,
 * then files the short task that holds the browser, with no checkout and no
 * crewmate, and closes that task when the browser ends. A refusal, or a
 * browser that does not open, files nothing. One launch opens at a time, so
 * two that overlap show the same browser.
 *
 * The first mate's ask is broadcast to every window by its id alone; only
 * this computer's own window answers it, within `LAUNCH_ASK_MS`, and an ask
 * nobody answered in time opens nothing later.
 */
export class BrowserLaunches {
  private readonly asks = new Map<string, Ask>();
  private readonly timer: (ms: number, fn: () => void) => () => void;
  /** The launch opening now, which the next one waits for. */
  private opening: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly options: {
      browsers: () => LaunchBrowsers | undefined;
      capture: Pick<
        TaskCapture,
        "fileLaunchedBrowser" | "closeLaunchedBrowser" | "closeLeftLaunchedBrowsers"
      >;
      broadcast: (event: FmEvent) => void;
      timer?: (ms: number, fn: () => void) => () => void;
      askMs?: number;
      newId?: () => string;
    },
  ) {
    this.timer = options.timer ?? defaultTimer;
  }

  /** A start closes the tasks of browsers a quit or a crash left: none runs yet. */
  closeLeftOvers(): void {
    this.options.capture.closeLeftLaunchedBrowsers();
  }

  /**
   * The window's launch: the captain's own Open browser, or its answer to
   * the first mate's ask, by the ask's id. One browser of the captain's own
   * runs at a time: a second launch shows the one open, as the window has
   * one place for it.
   */
  async launch(request: BrowserLaunch): Promise<BrowserLaunchResult> {
    const ask = request.ask === undefined ? undefined : this.asks.get(request.ask);
    if (request.ask !== undefined) {
      // An ask already answered, or one nobody answered in time, opens nothing.
      if (!ask) return { ok: false, text: m.cardBrowserLaunchAskGone() };
      this.asks.delete(request.ask);
      ask.cancel();
    }
    if (request.refused) {
      ask?.answer(new Error(ASK_WORDS[request.refused]));
      return { ok: false, text: m.cardBrowserLaunchAskGone() };
    }
    const opened = await this.open(request.title, ask ? "firstmate" : "captain");
    if (!opened.ok) {
      ask?.answer(new Error(ASK_WORDS.refused(opened.served)));
      return { ok: false, text: opened.text };
    }
    const address = ask?.address;
    ask?.answer({
      text: opened.again ? ASK_WORDS.again : address ? ASK_WORDS.openedAt : ASK_WORDS.opened,
    });
    return { ok: true, taskId: opened.taskId, ...(address ? { address } : {}) };
  }

  /**
   * The first mate's asked launch: told to every window by its id, answered
   * by this computer's own window opening the browser, or saying why it did
   * not. Refused in words at once by the policy or the limit, and when no
   * window answers in time.
   */
  ask(address?: string): Promise<{ text: string }> {
    const browsers = this.options.browsers();
    // The first mate reads the refusal in English, whatever the window speaks.
    const refusal = inLanguage(SOURCE_LANGUAGE, () =>
      !browsers
        ? m.settingsPolicyBrowserOff()
        : browsers.launchedOpen()
          ? undefined
          : browsers.launchRefusal(),
    );
    if (refusal) return Promise.reject(new Error(ASK_WORDS.refused(refusal)));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const cancel = this.timer(this.options.askMs ?? LAUNCH_ASK_MS, () => {
        if (!this.asks.delete(id)) return;
        reject(new Error(ASK_WORDS.noWindow));
      });
      this.asks.set(id, {
        ...(address ? { address } : {}),
        answer: (said) => (said instanceof Error ? reject(said) : resolve(said)),
        cancel,
      });
      this.options.broadcast({ type: "browser_launch_asked", ask: id });
    });
  }

  /** The browser the window shows, once the launch before it has finished opening. */
  private open(title: string, actor: "captain" | "firstmate"): Promise<Opened> {
    const run = this.opening.then(() => this.openNow(title, actor));
    this.opening = run.catch(() => undefined);
    return run;
  }

  /**
   * The browser the window shows: the one already open, or a new one, whose
   * task is filed once it opened.
   */
  private async openNow(title: string, actor: "captain" | "firstmate"): Promise<Opened> {
    const browsers = this.options.browsers();
    // Each refusal twice: in the captain's words for the window, in English for the first mate.
    const refused = (word: () => string) => ({
      ok: false as const,
      text: word(),
      served: inLanguage(SOURCE_LANGUAGE, word),
    });
    if (!browsers) return refused(() => m.settingsPolicyBrowserOff());
    const open = browsers.launchedOpen();
    if (open) return { ok: true, taskId: open, again: true };
    if (browsers.launchRefusal()) return refused(() => browsers.launchRefusal() ?? "");
    const id = this.options.newId?.() ?? randomUUID().slice(0, 8);
    const started = await browsers.launch(id);
    if (!started.ok) {
      return {
        ok: false,
        text: started.text,
        served: inLanguage(
          SOURCE_LANGUAGE,
          () => browsers.launchRefusal() ?? m.cardBrowserLaunchFailed(),
        ),
      };
    }
    this.options.capture.fileLaunchedBrowser({ id, title, actor });
    // A browser that already ended told its end before its task was there to close.
    if (browsers.launchedOpen() !== id) this.options.capture.closeLaunchedBrowser(id);
    return { ok: true, taskId: id };
  }
}
