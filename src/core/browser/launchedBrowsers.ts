import * as m from "@shared/i18n/messages.generated";
import type {
  BrowserLaunchedSignIn,
  TaskBrowserCommandResult,
  TaskBrowserFact,
  TaskBrowserHandle,
} from "@shared/taskBrowser";
import { browserPolicyResult } from "./browserPolicy";
import type { Browser, BrowsersCore } from "./browserRecord";

/**
 * How long a browser the captain opened waits for a window to watch it:
 * long enough for its window to show it, or to load again, and no longer.
 */
export const LAUNCH_GRACE_MS = 10_000;

/** What only `TaskBrowsers` holds that the browsers the captain opens reach. */
export type LaunchedCore = {
  /**
   * The tasks whose browser the captain opened, named before it starts so
   * nothing it says on the way reaches the record, a crewmate or the disk.
   */
  readonly tasks: Set<string>;
  /** Whether a view watches the task's browser now. */
  watched(taskId: string): boolean;
  /** A watch from before the launch goes: it is nobody's view of it. */
  forgetWatch(taskId: string): void;
  disabled(): boolean;
  policyCancellation(): () => boolean;
  /** Why Open browser cannot open one now (`TaskBrowsers.launchRefusal`). */
  refusal(): string | undefined;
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
  constructor(
    private readonly core: BrowsersCore,
    private readonly own: LaunchedCore,
  ) {}

  /**
   * A window that shows a browser the captain opened holds it while that
   * window lives (`BrowserViews`): Hide stops its pictures, not its page.
   * Once the last hold is released, the window's loss, it waits its grace
   * for another watch, as a window that loads again watches again, and
   * then ends. Nothing for any other browser.
   */
  hold(taskId: string): (() => void) | undefined {
    const browser = this.core.browsers.get(taskId);
    if (!browser?.launched) return undefined;
    browser.holders = (browser.holders ?? 0) + 1;
    browser.cancelGrace?.();
    browser.cancelGrace = undefined;
    return () => {
      if (this.core.browsers.get(taskId) !== browser) return;
      browser.holders = Math.max(0, (browser.holders ?? 1) - 1);
      if (!browser.holders && !this.own.watched(taskId)) this.awaitWatch(taskId, browser);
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
    // Only the window the launch answers watches it.
    this.own.forgetWatch(taskId);
    return this.core.serial(
      taskId,
      async (): Promise<{ ok: true; handle: TaskBrowserHandle } | { ok: false; text: string }> => {
        const full = this.own.refusal();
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
        if (!this.own.watched(taskId)) this.awaitWatch(taskId, browser);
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
    if (!browser?.launched || this.own.disabled()) return undefined;
    const fact = this.own.lifecycleFact(taskId);
    if (fact?.state !== "open") return undefined;
    return {
      ...fact,
      ...this.core.grants.launchedOffer(browser),
      ...(browser.keeping ? { keeping: browser.keeping } : {}),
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
    if (!browser?.launched || !this.core.isHandled(browser, handle)) {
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
    browser.cancelGrace?.();
    browser.cancelGrace = this.core.timer(
      this.core.options.launchGraceMs ?? LAUNCH_GRACE_MS,
      () => {
        browser.cancelGrace = undefined;
        if (this.core.browsers.get(taskId) === browser && !this.own.watched(taskId)) {
          void this.end(taskId);
        }
      },
    );
  }

  /**
   * The browser ends with everything it held, and its task closes: the one
   * way it ends, whether by Close, its window's loss, its page's crash, its
   * task's close, the policy or the app's quit, and only once. The sign-in
   * the captain chose to keep is listed first, as far as it can be; a
   * failure there never keeps the browser or its task. A quit cannot wait
   * for it, and keeps what the last page move listed.
   */
  async end(taskId: string, options: { quitting?: true } = {}): Promise<void> {
    const browser = this.core.browsers.get(taskId);
    if (!browser?.launched || browser.ending) return;
    browser.ending = true;
    browser.cancelGrace?.();
    browser.cancelGrace = undefined;
    if (!options.quitting) {
      try {
        await this.core.grants.keepLaunched(taskId, browser);
      } catch {
        // The sign-in stays unlisted, as a refused keep leaves it; the browser still ends.
      }
    }
    if (this.core.browsers.get(taskId) === browser) this.own.drop(taskId, browser);
    this.core.options.launchedEnded?.(taskId);
  }
}
