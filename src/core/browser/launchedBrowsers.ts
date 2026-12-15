import * as m from "@shared/i18n/messages.generated";
import type {
  BrowserLaunchedSignIn,
  TaskBrowserCommandResult,
  TaskBrowserFact,
  TaskBrowserHandle,
} from "@shared/taskBrowser";
import { browserPolicyResult } from "./browserPolicy";
import { type Browser, type BrowsersCore, pageAddress } from "./browserRecord";
import type { TaskBrowsersOptions } from "./taskBrowserOptions";

/**
 * How long a browser the captain opened waits for a window to watch it:
 * long enough for its window to show it, or to load again, and no longer.
 */
export const LAUNCH_GRACE_MS = 10_000;

// i18n-exempt: the crewmate's tool answer, served only to a model
export const LAUNCHED_REFUSAL =
  "This task's browser is the captain's own: no crewmate or first mate can read or drive it.";

/**
 * The options every owner of `TaskBrowsers` reads, with a browser the
 * captain opened kept out of what they tell: no line on its task's record,
 * no crewmate wake, and no page kept for a restart. Its change still reaches
 * the window, which reads it through its own channel alone.
 */
export function fenceLaunched(
  options: TaskBrowsersOptions,
  launched: ReadonlySet<string>,
): TaskBrowsersOptions {
  const told = (taskId: string, tell: () => void): void => {
    if (!launched.has(taskId)) tell();
  };
  const { note, onReturned, onUnanswered, onSlotFree, kept } = options;
  return {
    ...options,
    ...(note ? { note: (taskId, text) => told(taskId, () => note(taskId, text)) } : {}),
    ...(onReturned
      ? { onReturned: (taskId, back) => told(taskId, () => onReturned(taskId, back)) }
      : {}),
    ...(onUnanswered
      ? { onUnanswered: (taskId, said) => told(taskId, () => onUnanswered(taskId, said)) }
      : {}),
    ...(onSlotFree
      ? { onSlotFree: (taskId, free) => told(taskId, () => onSlotFree(taskId, free)) }
      : {}),
    ...(kept
      ? {
          kept: {
            read: (taskId) => (launched.has(taskId) ? undefined : kept.read(taskId)),
            write: (taskId, page) => told(taskId, () => kept.write(taskId, page)),
            remove: (taskId) => kept.remove(taskId),
          },
        }
      : {}),
  };
}

/**
 * What Give to crewmate offers of a browser the captain opened
 * (docs/task-browser.md, "Giving a page to a crewmate"): only a clean page
 * at its page's clean address, which the captain confirms. The page itself
 * never goes: a site can keep a sign-in in the page's context at any moment,
 * up to the instant it would change hands, so no check could show it holds
 * nothing of the captain's.
 */
function giveFact(browser: Browser): Pick<TaskBrowserFact & { state: "open" }, "give"> {
  const clean = cleanAddress(pageAddress(browser));
  return clean ? { give: { clean } } : {};
}

/** An http or https address's host name, or nothing for any other address. */
function websiteHost(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && parsed.hostname ? parsed.hostname : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The address a clean page of a website opens at: the page's own, without
 * its query, fragment or any name and password, which may carry a sign-in
 * link's code or token. Nothing for anything else.
 */
export function cleanAddress(url: string): string | undefined {
  if (!websiteHost(url)) return undefined;
  const parsed = new URL(url);
  parsed.search = "";
  parsed.hash = "";
  parsed.username = "";
  parsed.password = "";
  return parsed.href;
}

/** What only `TaskBrowsers` holds that the browsers the captain opens reach. */
export type LaunchedCore = {
  /**
   * The tasks whose browser the captain opened, named before it starts so
   * nothing it says on the way reaches the record, a crewmate or the disk.
   */
  readonly tasks: Set<string>;
  /** The tasks a view watches the browser of now, by task. */
  readonly watchers: { has(taskId: string): boolean; delete(taskId: string): boolean };
  disabled(): boolean;
  /** Whether the computer runs as many task browsers as it may. */
  full(): boolean;
  policyCancellation(): () => boolean;
  lifecycleFact(taskId: string): TaskBrowserFact | undefined;
  /** The browser goes, and this run forgets its task (`TaskBrowsers.dropLaunched`). */
  drop(taskId: string, browser: Browser): void;
};

/**
 * The browsers the captain opens with Open browser (docs/task-browser.md,
 * "A browser you open"): the launch, the window's hold and grace, the
 * sign-in choices and the one way each ends.
 */
export class LaunchedBrowsers {
  /** What each window that holds a browser lets go of once it ends (`hold`). */
  private readonly holdEnds = new WeakMap<Browser, Set<() => void>>();
  /** The browsers whose end has run to its close, which nothing runs twice. */
  private readonly ended = new WeakSet<Browser>();

  constructor(
    private readonly core: BrowsersCore,
    private readonly own: LaunchedCore,
  ) {}

  /**
   * Why Open browser cannot open a browser on this computer now
   * (docs/task-browser.md, "A browser you open"): the policy, or the limit,
   * which it never makes room under by stopping another. Nothing when it can.
   */
  refusal(): string | undefined {
    if (this.own.disabled()) return browserPolicyResult().text;
    if (this.own.full()) return m.cardBrowserLaunchFull();
    return undefined;
  }

  /** The task of the browser the captain opened that runs here now, if one does and is not ending. */
  open(): string | undefined {
    for (const [taskId, browser] of this.core.browsers) {
      if (browser.launched && !browser.ending) return taskId;
    }
    return undefined;
  }

  /**
   * A window that shows a browser the captain opened holds it while that
   * window lives (`BrowserViews`): Hide stops its pictures, not its page.
   * Once the last hold is released, the window's loss, it waits its grace
   * for another watch, as a window that loads again watches again, and
   * then ends. Nothing for any other browser, or one already ending.
   * `ended` is told once it ends, so the window lets go of its hold then;
   * the release keeps the browser's task and number, never the browser.
   */
  hold(taskId: string, ended: () => void): (() => void) | undefined {
    const browser = this.core.browsers.get(taskId);
    if (!browser?.launched || browser.ending) return undefined;
    browser.holders = (browser.holders ?? 0) + 1;
    browser.cancelGrace?.();
    browser.cancelGrace = undefined;
    const ends = this.holdEnds.get(browser) ?? new Set<() => void>();
    ends.add(ended);
    this.holdEnds.set(browser, ends);
    const generation = browser.generation;
    return () => {
      ends.delete(ended);
      const held = this.core.browsers.get(taskId);
      if (!held?.launched || held.generation !== generation) return;
      held.holders = Math.max(0, (held.holders ?? 1) - 1);
      if (!held.holders && !this.own.watchers.has(taskId)) this.awaitWatch(taskId, held);
    };
  }

  /**
   * A fresh browser for the task that holds it, the captain's from before
   * anything loads, on a blank page. Nothing of it reaches the task's
   * record, a crewmate or the disk, and it ends unless a window watches it
   * within its grace.
   */
  async launch(
    taskId: string,
  ): Promise<{ ok: true; handle: TaskBrowserHandle } | { ok: false; text: string }> {
    const cancelled = this.own.policyCancellation();
    if (cancelled()) return browserPolicyResult();
    this.own.tasks.add(taskId);
    // Only the window the launch answers watches it: an earlier watch is nobody's view of it.
    this.own.watchers.delete(taskId);
    return this.core.serial(
      taskId,
      async (): Promise<{ ok: true; handle: TaskBrowserHandle } | { ok: false; text: string }> => {
        const full = this.refusal();
        if (full) return { ok: false, text: full };
        const browser = await this.core.start(taskId, "about:blank", "", {
          captains: true,
          launched: true,
          cancelled,
        });
        if (!browser) {
          return cancelled()
            ? browserPolicyResult()
            : { ok: false, text: m.cardBrowserLaunchFailed() };
        }
        if (!this.own.watchers.has(taskId)) this.awaitWatch(taskId, browser);
        return { ok: true, handle: { session: this.core.session, generation: browser.generation } };
      },
    );
  }

  /**
   * A browser the captain opened as its window reads it, and only its
   * window: every other reader gets nothing of it (`TaskBrowsers.fact`).
   */
  fact(taskId: string): TaskBrowserFact | undefined {
    const browser = this.core.browsers.get(taskId);
    // One on its way out is gone to its window already: its view closes at once.
    if (!browser?.launched || browser.ending || this.own.disabled()) return undefined;
    const fact = this.own.lifecycleFact(taskId);
    if (fact?.state !== "open") return undefined;
    return {
      ...fact,
      ...(this.core.grants.launchedCarries(browser) ? { carries: true as const } : {}),
      ...this.core.grants.launchedOffer(browser),
      ...(browser.keeping ? { keeping: browser.keeping } : {}),
      ...giveFact(browser),
    };
  }

  /**
   * The captain's Use my sign-in or Keep my sign-in, bound to the site and
   * the offered sign-in their view showed, which the turn checks again
   * before the kept profile is touched (`savedSignInGrants.ts`).
   */
  signIn(
    taskId: string,
    handle: TaskBrowserHandle,
    choice: BrowserLaunchedSignIn,
  ): Promise<TaskBrowserCommandResult> {
    if (this.own.disabled()) return Promise.resolve(browserPolicyResult());
    const browser = this.core.browsers.get(taskId);
    if (!browser?.launched || browser.ending || !this.core.isHandled(browser, handle)) {
      return Promise.resolve({ ok: false, text: m.cardBrowserLaunchGone() });
    }
    return this.core.serial(taskId, () =>
      choice.choice === "use"
        ? this.core.grants.signInLaunched(taskId, browser, choice)
        : this.core.grants.keepForLaunched(taskId, browser, choice),
    );
  }

  /**
   * The browser waits its grace for a window to watch it before it ends:
   * its window's first watch, or another after the last one ended, as a
   * window that loads again watches again.
   */
  awaitWatch(taskId: string, browser: Browser): void {
    if (browser.ending) return;
    browser.cancelGrace?.();
    browser.cancelGrace = this.core.timer(
      this.core.options.launchGraceMs ?? LAUNCH_GRACE_MS,
      () => {
        browser.cancelGrace = undefined;
        if (this.core.browsers.get(taskId) === browser && !this.own.watchers.has(taskId)) {
          void this.end(taskId);
        }
      },
    );
  }

  /**
   * The browser ends with everything it held, and its task closes: the one
   * way it ends, whether by Close, its window's loss, its page's crash, its
   * task's close, the policy or the app's quit, and only once. From its
   * start its window reads it as gone, no launch shows it again and no
   * download still running is saved. The sign-in the captain chose to keep
   * is read from its page first, for `KEEP_READ_MS` at most, and its write
   * to the kept profile goes on after the browser ended, which never waits
   * for it; a failure there never keeps the browser or its task. A quit or a
   * home stop cannot wait even for the read, one already under way included,
   * whose late answer carries nothing, and keeps what the last page move
   * carried.
   */
  async end(taskId: string, options: { quitting?: true } = {}): Promise<void> {
    const browser = this.core.browsers.get(taskId);
    if (!browser?.launched) return;
    if (browser.ending) {
      if (options.quitting) this.finish(taskId, browser);
      return;
    }
    browser.ending = true;
    browser.cancelGrace?.();
    browser.cancelGrace = undefined;
    this.core.options.onChange?.(taskId);
    if (!options.quitting) {
      try {
        await this.core.grants.keepLaunched(taskId, browser);
      } catch {
        // The sign-in stays unlisted, as a refused keep leaves it; the browser still ends.
      }
    }
    this.finish(taskId, browser);
  }

  /** The browser goes, every window's hold on it with it, and its task closes, once. */
  private finish(taskId: string, browser: Browser): void {
    if (this.ended.has(browser)) return;
    this.ended.add(browser);
    for (const ended of this.holdEnds.get(browser) ?? []) ended();
    this.holdEnds.delete(browser);
    if (this.core.browsers.get(taskId) === browser) this.own.drop(taskId, browser);
    this.core.options.launchedEnded?.(taskId);
  }
}
