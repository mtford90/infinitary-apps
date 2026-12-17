import { randomUUID } from "node:crypto";
import type {
  LivePageEffect,
  LivePageEffectValue,
  LivePageNotice,
  LivePageProgramOrder,
  LivePageProgramReply,
  LivePageRequest,
  LivePageSideEffect,
} from "@shared/livePageProgram";
import {
  OWN_WINDOW_WORDS,
  type OwnWindowAnswer,
  type OwnWindowAsk,
  type OwnWindowAsked,
} from "@shared/ownWindow";
import type { BrowserViewer } from "./browser/browserViews";
import { contractChange, listsChange } from "./connection/contractChanges";
import type { HostPanelShot, HostWindowPopup } from "./host";

/** The window photographs a panel for its first mate (`window-panel-capture.md`). */
const WINDOW_PANEL_CAPTURE = contractChange("window-panel-capture");
const WINDOW_TASK_PAGE_PROGRAM = contractChange("window-task-page-program");

/** Leave time for the window to sign the session in to the guard before it offers a page. */
const OPEN_WITHIN_MS = 15_000;
const EFFECT_WITHIN_MS = 30_000;

type PageOpen = Extract<LivePageProgramOrder, { kind: "open" }>;
type PageWaiting = { browser: string; finish: (endpoint?: string) => void };
type PagePolicy = {
  browser: string;
  parent?: string;
  decide: (request: LivePageRequest) => boolean;
  notice: (notice: LivePageNotice) => void;
  sideEffect: (effect: LivePageSideEffect) => void;
  popup?: (generation: string, url: string) => HostWindowPopup | undefined;
  offered?: HostWindowPopup["offered"];
};
type PageEffectWaiting = {
  browser: string;
  generation: string;
  finish: (result?: LivePageEffectValue) => void;
};

type Kind = OwnWindowAsk["kind"];
type AnswerOf<K extends Kind> = Extract<OwnWindowAnswer, { kind: K }>;
type Waiting = {
  kind: Kind;
  resolve: (answer: OwnWindowAnswer) => void;
  reject: (error: Error) => void;
};

/**
 * This computer's window, as a first mate a command started reaches it
 * (docs/run.md, "The window opened beside it"). That first mate has no
 * desktop: what only a program in the person's own session can do, it asks
 * of the window opened beside it, over the window's own connection, and
 * the window answers from its own program. With no window open there is
 * nobody to ask, which each caller says in its own plain words.
 */
export class OwnWindow {
  private window: BrowserViewer | null = null;
  private readonly waiting = new Map<string, Waiting>();
  private pages: { window: BrowserViewer; lifetime: AbortController } | null = null;
  private readonly opening = new Map<string, PageWaiting>();
  private readonly pagePolicies = new Map<string, PagePolicy>();
  private readonly pageEffects = new Map<string, PageEffectWaiting>();

  constructor(private readonly send: (asked: OwnWindowAsked) => void) {}

  /** The window says it is open, on the connection that asked; it is forgotten when that connection drops. */
  here(window: BrowserViewer): void {
    if (this.window === window) return;
    const previous = this.pages;
    this.pages = null;
    if (previous) {
      for (const [generation, policy] of this.pagePolicies) {
        // The replaced connection may still be alive. Retire the native owners there too.
        if (!policy.parent)
          previous.window.orderLivePage?.({ kind: "close", browser: policy.browser, generation });
      }
      previous.lifetime.abort();
    }
    this.pagePolicies.clear();
    if (window.orderLivePage && listsChange(window.changes, WINDOW_TASK_PAGE_PROGRAM)) {
      const lease = { window, lifetime: new AbortController() };
      this.pages = lease;
      window.onGone(() => {
        lease.lifetime.abort();
        if (this.pages === lease) {
          this.pagePolicies.clear();
          this.pages = null;
        }
      });
    }
    this.window = window;
    window.onGone(() => {
      if (this.window !== window) return;
      this.window = null;
      for (const [id, ask] of this.waiting) {
        this.waiting.delete(id);
        ask.reject(new Error(OWN_WINDOW_WORDS.windowLeft));
      }
    });
  }

  open(): boolean {
    return this.window !== null;
  }

  /** An old lease cannot address the replacement window even if it reuses the same browser. */
  livePageProgram(): {
    signal: AbortSignal;
    open: (
      page: PageOpen,
      decide: PagePolicy["decide"],
      notice?: PagePolicy["notice"],
      popup?: PagePolicy["popup"],
      sideEffect?: PagePolicy["sideEffect"],
    ) => Promise<string>;
    close: (browser: string, generation: string) => void;
    effect: (
      browser: string,
      generation: string,
      effect: LivePageEffect,
    ) => Promise<LivePageEffectValue>;
  } | null {
    const window = this.pages?.window;
    const signal = this.pages?.lifetime.signal;
    if (!window?.orderLivePage || !signal || signal.aborted) return null;
    const send = (order: LivePageProgramOrder): boolean =>
      !signal.aborted && window.orderLivePage?.(order) === true;
    const close = (browser: string, generation: string): void => {
      if (signal.aborted || this.pagePolicies.get(generation)?.browser !== browser) return;
      this.pagePolicies.delete(generation);
      this.opening.get(generation)?.finish();
      for (const [child, policy] of this.pagePolicies) {
        if (policy.parent === generation && policy.browser === browser) {
          close(browser, child);
          policy.notice({ kind: "closed" });
        }
      }
      for (const wait of this.pageEffects.values()) {
        if (wait.browser === browser && wait.generation === generation) wait.finish();
      }
      send({ kind: "close", browser, generation });
    };
    return {
      signal,
      close,
      effect: (browser, generation, effect) =>
        new Promise((resolve, reject) => {
          if (
            signal.aborted ||
            this.pagePolicies.get(generation)?.browser !== browser ||
            this.pagePolicies.get(generation)?.offered ||
            this.opening.has(generation)
          ) {
            reject(new Error("The window page lease is unavailable"));
            return;
          }
          const call = randomUUID();
          const ended = () => finish();
          const finish = (result?: LivePageEffectValue): void => {
            if (!this.pageEffects.delete(call)) return;
            clearTimeout(deadline);
            signal.removeEventListener("abort", ended);
            if (result) resolve(result);
            else reject(new Error("The window page effect did not answer"));
          };
          const deadline = setTimeout(ended, EFFECT_WITHIN_MS);
          deadline.unref?.();
          this.pageEffects.set(call, { browser, generation, finish });
          signal.addEventListener("abort", ended, { once: true });
          if (!send({ kind: "effect", browser, generation, effect, call })) finish();
        }),
      open: (page, decide, notice = () => undefined, popup, sideEffect = () => undefined) =>
        new Promise((resolve, reject) => {
          const { browser, generation } = page;
          if (signal.aborted || this.pagePolicies.has(generation)) {
            reject(new Error("The window page lease is unavailable"));
            return;
          }
          const finish = (endpoint?: string): void => {
            this.opening.delete(generation);
            signal.removeEventListener("abort", ended);
            clearTimeout(deadline);
            if (endpoint) resolve(endpoint);
            else {
              this.pagePolicies.delete(generation);
              reject(new Error("The window did not offer a page"));
            }
          };
          const ended = (): void => finish();
          const deadline = setTimeout(() => close(browser, generation), OPEN_WITHIN_MS);
          deadline.unref?.();
          signal.addEventListener("abort", ended, { once: true });
          this.pagePolicies.set(generation, {
            browser,
            decide,
            notice,
            sideEffect,
            ...(popup ? { popup } : {}),
          });
          this.opening.set(generation, { browser, finish });
          if (!send(page)) finish();
        }),
    };
  }

  livePageReply(window: BrowserViewer, reply: LivePageProgramReply): boolean | undefined {
    if (window !== this.pages?.window || this.pages.lifetime.signal.aborted) return;
    if (reply.kind === "request") {
      const policy = this.pagePolicies.get(reply.generation);
      try {
        return policy?.browser === reply.browser && policy.decide(reply.request) === true;
      } catch {
        return false;
      }
    }
    if (reply.kind === "popup") {
      const parent = this.pagePolicies.get(reply.generation);
      if (parent?.browser !== reply.browser || this.pagePolicies.has(reply.child)) return false;
      const accepted = parent.popup?.(reply.child, reply.url);
      if (!accepted) return false;
      this.pagePolicies.set(reply.child, {
        browser: reply.browser,
        parent: reply.generation,
        decide: parent.decide,
        sideEffect: parent.sideEffect,
        ...accepted,
      });
      return true;
    }
    if (reply.kind === "side-effect") {
      const held = this.pagePolicies.get(reply.generation);
      if (held?.browser === reply.browser) held.sideEffect(reply.effect);
      return;
    }
    if (reply.kind === "notice") {
      const held = this.pagePolicies.get(reply.generation);
      if (held?.browser === reply.browser) held.notice(reply.notice);
      return;
    }
    if (reply.kind === "effect-result") {
      const wait = this.pageEffects.get(reply.call);
      if (wait?.browser === reply.browser && wait.generation === reply.generation)
        wait.finish(reply.result);
      return;
    }
    const waiting = this.opening.get(reply.generation);
    if (waiting?.browser === reply.browser) {
      waiting.finish(reply.kind === "opened" ? reply.endpoint : undefined);
      return;
    }
    const child = this.pagePolicies.get(reply.generation);
    if (child?.browser !== reply.browser) return;
    if (reply.kind === "opened" && child.offered) {
      const offered = child.offered;
      delete child.offered;
      offered(reply.endpoint);
    } else if (reply.kind === "refused" && child.offered) {
      this.pagePolicies.delete(reply.generation);
      child.notice({ kind: "gone", reason: "popup-not-adopted" });
    }
  }

  /** Whether the open window answers the `capture-panel` ask: a window from before it never answers it. */
  takesPanelCaptures(): boolean {
    return listsChange(this.window?.changes, WINDOW_PANEL_CAPTURE);
  }

  /** Asks the window one thing; rejects in plain words when none is open, it leaves, or it could not. */
  async ask<K extends Kind>(ask: Extract<OwnWindowAsk, { kind: K }>): Promise<AnswerOf<K>> {
    if (!this.window) throw new Error(OWN_WINDOW_WORDS.noWindow);
    const id = randomUUID();
    const answered = new Promise<OwnWindowAnswer>((resolve, reject) => {
      this.waiting.set(id, { kind: ask.kind, resolve, reject });
    });
    this.send({ id, ask });
    const answer = await answered;
    if (answer.kind === "failed") throw new Error(answer.message);
    return answer as AnswerOf<K>;
  }

  /**
   * One panel's picture as the window draws it (`HostPanelCapture`):
   * `no-window` when none is open to ask. A window from before this ask
   * would never answer it, so it is refused in plain words instead.
   */
  async capturePanel(input: {
    panelId: string;
    theme: "dark" | "light";
  }): Promise<HostPanelShot | null | "no-window"> {
    if (!this.window) return "no-window";
    if (!this.takesPanelCaptures())
      throw new Error(
        "Infinitary's window on this computer is older than its first mate and cannot photograph a panel; quit Infinitary and open it again",
      );
    const { picture } = await this.ask({ kind: "capture-panel", ...input });
    if (picture === "no-window") return "no-window";
    if (picture === "no-panel") return null;
    return {
      png: Buffer.from(picture.png, "base64"),
      width: picture.width,
      height: picture.height,
    };
  }

  /** The window's answer to one ask; an answer to none, or of another kind, changes nothing. */
  answer(id: string, answer: OwnWindowAnswer): void {
    const ask = this.waiting.get(id);
    if (!ask || (answer.kind !== "failed" && answer.kind !== ask.kind)) return;
    this.waiting.delete(id);
    ask.resolve(answer);
  }
}
