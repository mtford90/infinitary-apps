import type { HostBrowserRefusal } from "@core/host";
import type { LivePageEffect, LivePageEffectValue, LivePageNotice } from "@shared/livePageProgram";
import {
  BrowserWindow,
  type Rectangle,
  type Session,
  type WebContents,
  WebContentsView,
} from "electron";
import { cookieJar } from "../host/pageCookies";
import { pageNavigation } from "../host/pageNavigation";
import { guardNavigations, PAGE_PREFERENCES } from "../host/pagePolicy";
import { refuseTaskPageAuthentication } from "../host/taskBrowserNetwork";
import { ordinaryUserAgent } from "../host/taskBrowserRequestIdentity";
import { isLivePageOwner, markLivePageOwner } from "./owners";
import { followPageNotices } from "./pageNotices";
import { type PageRelay, type RelayRefusal, relayKey, startPageRelay } from "./pageRelay";
import { type LivePagePolicy, type LivePageSession, openLivePageSession } from "./session";

/**
 * The window program's live pages (docs/task-browser.md, "A live page in
 * the window"): each one a real page, drawn natively in the window while
 * it is presented there and kept by a hidden owner window of its own
 * otherwise, so closing or reloading the window never loses it. Only this
 * registry makes, moves or ends one.
 */

export type LivePageViewport = { width: number; height: number };

export type LivePageSpec = {
  /** Pages of one browser share its session; no other page does. */
  browser: string;
  page: string;
  viewport: LivePageViewport;
  allow: LivePagePolicy;
  /** The background policy is installed before a native guest can make its first request. */
  background?: NonNullable<Parameters<typeof openLivePageSession>[2]> & {
    onRefused: (page: string, refusal: HostBrowserRefusal) => void;
    onPopupRefused?: (page: string, url: string) => void;
    notice?: (page: string, notice: LivePageNotice) => void;
    /** A provisional slot consumed synchronously by Chromium; its requests wait for admission. */
    reservePopup: (
      opener: string,
      url: string,
      viewport: LivePageViewport,
    ) =>
      | {
          page: string;
          viewport: LivePageViewport;
          adopted: (offer: Promise<{ endpoint: string }>) => void;
          failed: (error: unknown) => void;
        }
      | undefined;
  };
};

/** Why a live page ended, once. */
export type LivePageEnd =
  | "closed"
  | "client-gone"
  | "crashed"
  | "destroyed"
  | "protocol-detached"
  | "program-ends";

export type Presentation = "presented" | "not-eligible" | "unknown-page";

export type LivePagesDeps = {
  /**
   * Whether a window may show a new live page: one the person sees, as a
   * merely hidden window does not, or any window of a run that never shows
   * one (a journey's).
   */
  eligible: (win: BrowserWindow) => boolean;
  /** A page's state for its background, once each. */
  ready?: (page: string) => void;
  gone?: (page: string, why: LivePageEnd) => void;
  refused?: (page: string, refusal: RelayRefusal) => void;
  /** The last live page ended. */
  emptied?: () => void;
  fromPartition: (partition: string) => Session;
  connectWithinMs?: number;
  /** A browser's last page ended and its session was cleared, with what could not be. */
  sessionEnded?: (browser: string, partition: string, problems: string[]) => void;
  /** A browser's session that could not be wholly cleared. */
  onProblem?: (text: string) => void;
};

/** One browser's pages, its session and the relay key its paired background holds for all of them. */
type Browser = { session: LivePageSession; pages: Set<string>; key: string };

type Page = {
  id: string;
  browser: string;
  viewport: LivePageViewport;
  view: WebContentsView;
  contents: WebContents;
  owner: BrowserWindow;
  relay: PageRelay | null;
  navigation: ReturnType<typeof pageNavigation>;
  /**
   * The relay once its start settles, null if it failed: set as the start
   * begins, so an end while it starts closes the relay it brings before the
   * page is gone and its id free again.
   */
  relayStarted: Promise<PageRelay | null> | null;
  /** The window it is drawn in, or null while its owner keeps it. */
  shownIn: BrowserWindow | null;
  /** Holds back the person's input: keys at the page, the mouse at its shield. */
  fenced: boolean;
  shield: WebContentsView | null;
  ending: Promise<void> | null;
  writes: Set<Promise<void>>;
  /** Undoes every listener the page set on its own contents. */
  unfollow: () => void;
  ended?: (why: LivePageEnd) => void;
};

/** A transparent page above a fenced page: the person's pointer lands on it, never the page. */
const SHIELD_PAGE = "data:text/html,<body style='margin:0;background:transparent'></body>";
/** The shields' own in-memory session: they load nothing but `SHIELD_PAGE`. */
const SHIELD_PARTITION = "fm-live-page-shield";

export class LivePages {
  private readonly browsers = new Map<string, Browser>();
  private readonly pages = new Map<string, Page>();
  /** Each window showing pages, with what undoes its listeners. */
  private readonly windows = new Map<BrowserWindow, () => void>();
  private disposing: Promise<void> | null = null;
  /**
   * Every open and every end until it settles, its rollback, late relay and
   * session clearing included: a page that could not be made clears its
   * browser's session without ever being in `pages`, so the program's end
   * waits on these as well as on the pages left.
   */
  private readonly settling = new Set<Promise<unknown>>();

  constructor(private readonly deps: LivePagesDeps) {}

  size(): number {
    return this.pages.size;
  }

  ids(): string[] {
    return [...this.pages.keys()];
  }

  /**
   * The relay endpoint of a new page once its first document loaded; hand it
   * only to its background. A page that ends before then, or fails to open,
   * leaves nothing behind: what was made is ended, a relay made too late is
   * closed, and a browser left with no page ends its session.
   */
  open(spec: LivePageSpec): Promise<{ endpoint: string }> {
    return this.settles(this.opening(spec));
  }

  private async opening(spec: LivePageSpec): Promise<{ endpoint: string }> {
    if (this.disposing) throw new Error("live pages are closing with the program");
    const known = this.pages.get(spec.page);
    if (known?.ending) throw new Error(`live page ${spec.page} is still ending`);
    if (known) throw new Error(`live page ${spec.page} is already open`);
    const browser = this.browserFor(spec);
    let page: Page;
    try {
      page = this.make(spec, browser);
    } catch (error) {
      await this.release(spec.browser);
      throw error;
    }
    try {
      await browser.session.ready;
      if (page.ending) throw new Error(`live page ${page.id} ended while it opened`);
      await page.contents.loadURL("about:blank");
      return await this.offer(page, browser);
    } catch (error) {
      await this.end(page, "closed");
      throw error;
    }
  }

  private async offer(page: Page, browser: Browser): Promise<{ endpoint: string }> {
    let relay: PageRelay;
    try {
      const { contents } = page;
      if (page.ending) throw new Error(`live page ${page.id} ended while it opened`);
      contents.debugger.attach("1.3");
      let started!: (relay: PageRelay | null) => void;
      page.relayStarted = new Promise((resolve) => {
        started = resolve;
      });
      const starting = startPageRelay({
        target: {
          send: (method, params, sessionId) =>
            contents.debugger.sendCommand(method, params, sessionId),
          listen: (onEvent) => {
            const hear = (
              _event: Electron.Event,
              method: string,
              params: unknown,
              sessionId: string,
            ) => onEvent(method, params, sessionId || undefined);
            contents.debugger.on("message", hear);
            return () => contents.debugger.off("message", hear);
          },
        },
        key: browser.key,
        page: page.id,
        onClientGone: () => void this.end(page, "client-gone"),
        onRefused: (refusal) => this.deps.refused?.(page.id, refusal),
        ...(this.deps.connectWithinMs ? { connectWithinMs: this.deps.connectWithinMs } : {}),
      });
      void starting.then(started, () => started(null));
      relay = await starting;
      if (page.ending) {
        // The end closes the relay it waited for.
        await page.ending;
        throw new Error(`live page ${page.id} ended while it opened`);
      }
      page.relay = relay;
    } catch (error) {
      await this.end(page, "closed");
      throw error;
    }
    this.deps.ready?.(page.id);
    return { endpoint: relay.endpoint };
  }

  /** The page's owner, view and listeners, registered with its browser; rolled back if any of them fails. */
  private make(spec: LivePageSpec, browser: Browser, guest?: WebContents): Page {
    const { width, height } = spec.viewport;
    const preferences = { partition: browser.session.partition, ...PAGE_PREFERENCES };
    const owner = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      frame: false,
      resizable: false,
      focusable: false,
      skipTaskbar: true,
      paintWhenInitiallyHidden: true,
      webPreferences: preferences,
    });
    markLivePageOwner(owner);
    let view: WebContentsView | null = null;
    try {
      view = new WebContentsView(guest ? { webContents: guest } : { webPreferences: preferences });
      view.setBounds({ x: 0, y: 0, width, height });
      owner.contentView.addChildView(view);
      const page: Page = {
        id: spec.page,
        browser: spec.browser,
        viewport: spec.viewport,
        view,
        contents: view.webContents,
        owner,
        relay: null,
        navigation: pageNavigation(view.webContents),
        relayStarted: null,
        shownIn: null,
        fenced: true,
        shield: null,
        ending: null,
        writes: new Set(),
        unfollow: () => undefined,
        ...(spec.background?.notice
          ? {
              ended: (why: LivePageEnd) =>
                spec.background?.notice?.(
                  spec.page,
                  why === "closed" ? { kind: "closed" } : { kind: "gone", reason: why },
                ),
            }
          : {}),
      };
      page.contents.setWindowOpenHandler(({ url }) => {
        if (page.ending || this.disposing) return { action: "deny" };
        // Local documents never reach the request gate that waits for protocol preparation.
        if (!/^https?:/i.test(url)) {
          spec.background?.onPopupRefused?.(page.id, url);
          return { action: "deny" };
        }
        const popup = spec.background?.reservePopup(page.id, url, page.viewport);
        if (!popup || this.pages.has(popup.page)) return { action: "deny" };
        return {
          action: "allow",
          overrideBrowserWindowOptions: { webPreferences: preferences },
          createWindow: (options) => {
            // Electron supplies Chromium's guest as an internal BrowserWindow option.
            // Making a new WebContents or loading the URL here loses the opener and POST body.
            const native = (options as typeof options & { webContents?: WebContents }).webContents;
            try {
              if (!native) throw new Error("Chromium did not provide the original popup contents");
              if (page.ending || this.disposing || this.pages.has(popup.page))
                throw new Error("The popup reservation ended before adoption");
              const child = this.make(
                { ...spec, page: popup.page, viewport: popup.viewport },
                browser,
                native,
              );
              const offered = this.settles(this.offer(child, browser));
              void offered.catch(() => undefined);
              try {
                popup.adopted(offered);
              } catch {
                void this.end(child, "closed");
              }
              return child.contents;
            } catch (error) {
              if (native && !native.isDestroyed()) native.close();
              popup.failed(error);
              throw error;
            }
          },
        };
      });
      guardNavigations(page.contents, browser.session.allow);
      const background = spec.background;
      if (background) {
        page.contents.setUserAgent(ordinaryUserAgent(background.electronAgent));
        page.contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
      }
      const unfollow = this.follow(page);
      const stopRefusals = background
        ? refuseTaskPageAuthentication(page.contents, (why) => background.onRefused(page.id, why))
        : undefined;
      const stopNotices = background?.notice
        ? followPageNotices(page.contents, (notice) => background.notice?.(page.id, notice))
        : undefined;
      page.unfollow = () => {
        stopNotices?.();
        unfollow();
        page.navigation.end();
        stopRefusals?.();
      };
      this.pages.set(page.id, page);
      browser.pages.add(page.id);
      return page;
    } catch (error) {
      if (view && !view.webContents.isDestroyed()) view.webContents.close();
      if (!owner.isDestroyed()) owner.destroy();
      throw error;
    }
  }

  /**
   * Draws a page in `win` at `bounds`, in the window's own coordinates. A
   * window the person does not see takes no new page; the page stays with
   * its owner.
   */
  present(id: string, win: BrowserWindow, bounds: Rectangle): Presentation {
    const page = this.pages.get(id);
    if (!page || page.ending) return "unknown-page";
    if (win.isDestroyed() || isLivePageOwner(win) || !this.deps.eligible(win))
      return "not-eligible";
    this.detach(page);
    win.contentView.addChildView(page.view);
    page.view.setBounds(bounds);
    page.shownIn = win;
    this.followWindow(win);
    this.placeShield(page);
    return "presented";
  }

  /** Back to its owner: the page goes on, unseen. */
  withdraw(id: string): void {
    const page = this.pages.get(id);
    if (page && !page.ending) this.keep(page);
  }

  /** Every page `win` shows goes back to its owner, as when the window closes or reloads. */
  park(win: BrowserWindow): void {
    for (const page of this.pages.values()) if (page.shownIn === win) this.keep(page);
  }

  parkAll(): void {
    for (const win of [...this.windows.keys()]) this.park(win);
  }

  /** Whether the person's own input may reach the page; the relay's input always does. */
  fence(id: string, on: boolean): void {
    const page = this.pages.get(id);
    if (!page || page.ending) return;
    page.fenced = on;
    this.placeShield(page);
  }

  shownIn(id: string): BrowserWindow | null {
    return this.pages.get(id)?.shownIn ?? null;
  }

  pageOf(contents: WebContents): string | undefined {
    for (const page of this.pages.values()) {
      if (!page.ending && page.contents === contents) return page.id;
    }
  }

  async effect(
    id: string,
    effect: Exclude<LivePageEffect, { kind: "prepared" }>,
  ): Promise<LivePageEffectValue> {
    const page = this.pages.get(id);
    if (!page || page.ending || page.contents.isDestroyed())
      return { ok: false, code: "page-ended" };
    switch (effect.kind) {
      case "load":
        if (!/^https?:/i.test(effect.url) && effect.url !== "about:blank")
          return { ok: false, code: "refused-scheme" };
        return page.navigation.load(effect.url);
      case "history":
        return page.navigation.history(effect.direction);
      case "reload":
        return page.navigation.reload();
      case "settle":
        await page.navigation.settle();
        return { ok: true };
      case "resize":
        page.viewport = effect.viewport;
        if (!page.shownIn && !page.owner.isDestroyed()) {
          page.owner.setContentSize(effect.viewport.width, effect.viewport.height);
          page.view.setBounds({ x: 0, y: 0, ...effect.viewport });
        }
        return { ok: true };
      case "clear-storage": {
        const origin = URL.parse(effect.origin);
        if (!origin || origin.origin !== effect.origin || !/^https?:$/.test(origin.protocol))
          return { ok: false, code: "refused-origin" };
        await this.write(page, (session) =>
          session.clearStorageData({
            origin: effect.origin,
            storages: ["localstorage"],
          }),
        );
        return { ok: true };
      }
      case "cookies-all":
        return { ok: true, cookies: await cookieJar(page.contents.session).all() };
      case "cookies-set":
        await this.write(page, (session, current) =>
          cookieJar(session, current).set(effect.cookies),
        );
        return { ok: true };
      case "cookies-remove":
        await this.write(page, (session, current) =>
          cookieJar(session, current).remove(effect.cookies),
        );
        return { ok: true };
      case "permission":
        return this.browsers
          .get(page.browser)
          ?.session.permission(effect.origin, effect.permission, effect.granted)
          ? { ok: true }
          : { ok: false, code: "permission-not-applied" };
      case "revoke-permissions":
        this.browsers.get(page.browser)?.session.revokePermissions();
        return { ok: true };
    }
  }

  private async write(
    page: Page,
    run: (session: Session, current: () => boolean) => Promise<void>,
  ): Promise<void> {
    const current = () => !page.ending && !page.contents.isDestroyed();
    const writing = run(page.contents.session, current);
    page.writes.add(writing);
    try {
      await writing;
    } finally {
      page.writes.delete(writing);
    }
  }

  close(id: string): Promise<void> {
    const page = this.pages.get(id);
    return page ? this.end(page, "closed") : Promise.resolve();
  }

  async closeAll(why: LivePageEnd = "closed"): Promise<void> {
    await Promise.allSettled([...this.pages.values()].map((page) => this.end(page, why)));
  }

  /**
   * The program ends: every page ends, each browser's session is cleared,
   * and no page opens after. It settles only once every open and end under
   * way has, so what follows it finds nothing still listening or clearing,
   * and it never rejects: the program's own disposal comes after it.
   */
  dispose(): Promise<void> {
    this.disposing ??= (async () => {
      await this.closeAll("program-ends");
      while (this.settling.size > 0) await Promise.allSettled([...this.settling]);
    })();
    return this.disposing;
  }

  private settles<T>(work: Promise<T>): Promise<T> {
    this.settling.add(work);
    const settled = (): void => {
      this.settling.delete(work);
    };
    work.then(settled, settled);
    return work;
  }

  private browserFor(spec: LivePageSpec): Browser {
    const known = this.browsers.get(spec.browser);
    if (known) return known;
    const browser = {
      session: openLivePageSession(this.deps.fromPartition, spec.allow, spec.background),
      pages: new Set<string>(),
      key: relayKey(),
    };
    this.browsers.set(spec.browser, browser);
    return browser;
  }

  /** A browser left with no page ends its session, and its key with it. */
  private async release(id: string): Promise<void> {
    const browser = this.browsers.get(id);
    if (!browser || browser.pages.size > 0) return;
    this.browsers.delete(id);
    const problems = await browser.session.end();
    this.deps.sessionEnded?.(id, browser.session.partition, problems);
    if (problems.length > 0)
      (this.deps.onProblem ?? console.warn)(
        // i18n-exempt: a diagnostics line, read by no person in the app
        `[live pages] a browser's session was not wholly cleared: ${problems.join("; ")}`,
      );
  }

  /** The page's own ends: a crash, its contents gone, or its debugger taken away. */
  private follow(page: Page): () => void {
    const { contents } = page;
    const holdKeys = (event: Electron.Event): void => {
      if (page.fenced) event.preventDefault();
    };
    const crashed = (): void => void this.end(page, "crashed");
    const destroyed = (): void => void this.end(page, "destroyed");
    const detached = (): void => void this.end(page, "protocol-detached");
    // The relay's protocol input never passes `before-input-event`, so the
    // fence holds back only the person's keys; a protocol mouse event does
    // pass `before-mouse-event`, which is why the mouse fence is a shield.
    contents.on("before-input-event", holdKeys);
    contents.on("render-process-gone", crashed);
    contents.once("destroyed", destroyed);
    contents.debugger.on("detach", detached);
    return () => {
      if (contents.isDestroyed()) return;
      contents.off("before-input-event", holdKeys);
      contents.off("render-process-gone", crashed);
      contents.off("destroyed", destroyed);
      contents.debugger.off("detach", detached);
    };
  }

  /** A window showing pages hands them back to their owners as it closes, reloads or loses its renderer. */
  private followWindow(win: BrowserWindow): void {
    if (this.windows.has(win)) return;
    // The contents as subscribed: a closed window's own `webContents` can no longer be read.
    const contents = win.webContents;
    const park = (): void => this.park(win);
    const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
      if (details.isMainFrame && !details.isSameDocument) park();
    };
    win.on("close", park);
    win.on("closed", park);
    contents.on("did-start-navigation", navigated);
    contents.on("render-process-gone", park);
    this.windows.set(win, () => {
      win.off("close", park);
      win.off("closed", park);
      if (contents.isDestroyed()) return;
      contents.off("did-start-navigation", navigated);
      contents.off("render-process-gone", park);
    });
  }

  /** Lets go of a window once it shows no page. */
  private unfollowWindow(win: BrowserWindow): void {
    const unfollow = this.windows.get(win);
    if (!unfollow) return;
    for (const page of this.pages.values()) if (page.shownIn === win) return;
    this.windows.delete(win);
    unfollow();
  }

  private keep(page: Page): void {
    this.detach(page);
    if (!page.owner.isDestroyed()) {
      page.owner.contentView.addChildView(page.view);
      page.view.setBounds({ x: 0, y: 0, ...page.viewport });
    }
  }

  /**
   * Takes the page and its shield off whichever window holds them, and lets
   * go of a window it leaves showing no page: every move goes through here,
   * a present, a park and an end alike.
   */
  private detach(page: Page): void {
    const from = page.shownIn;
    const parent = from ?? page.owner;
    if (!parent.isDestroyed()) {
      parent.contentView.removeChildView(page.view);
      if (page.shield) parent.contentView.removeChildView(page.shield);
    }
    page.shownIn = null;
    if (from) this.unfollowWindow(from);
  }

  /** The shield sits right above a fenced page wherever the person could point at it. */
  private placeShield(page: Page): void {
    const win = page.shownIn;
    if (!win || win.isDestroyed()) return;
    if (!page.fenced) {
      if (page.shield) win.contentView.removeChildView(page.shield);
      return;
    }
    if (!page.shield) {
      page.shield = new WebContentsView({
        webPreferences: { partition: SHIELD_PARTITION, ...PAGE_PREFERENCES },
      });
      page.shield.setBackgroundColor("#00000000");
      void page.shield.webContents.loadURL(SHIELD_PAGE);
    }
    win.contentView.removeChildView(page.shield);
    win.contentView.addChildView(page.shield);
    page.shield.setBounds(page.view.getBounds());
  }

  /**
   * Ends a page once: relay, listeners, debugger, views, owner, and its
   * browser's session with its last page. Each step is taken whatever the
   * one before it threw, and what failed is said, so the page always leaves
   * the registry and its end never rejects.
   */
  private end(page: Page, why: LivePageEnd): Promise<void> {
    if (page.ending) return page.ending;
    page.ending = this.settles(
      (async () => {
        const problems: string[] = [];
        const step = async (what: string, work: () => unknown): Promise<void> => {
          try {
            await work();
          } catch (error) {
            problems.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
          }
        };
        // i18n-exempt: each step's name in a diagnostics line, read by no person in the app
        await step("notices", () => page.ended?.(why));
        await step("relay", async () => (page.relay ?? (await page.relayStarted))?.close());
        await step("listeners", () => page.unfollow());
        await step("debugger", () => {
          if (!page.contents.isDestroyed() && page.contents.debugger.isAttached())
            page.contents.debugger.detach();
        });
        await step("views", () => this.detach(page));
        await step("shield", () => {
          if (page.shield && !page.shield.webContents.isDestroyed())
            page.shield.webContents.close();
        });
        await step("contents", () => {
          if (!page.contents.isDestroyed()) page.contents.close();
        });
        await step("owner", () => {
          if (!page.owner.isDestroyed()) page.owner.destroy();
        });
        // An issued mutation can still settle after its page closes. Never clear ahead of it.
        await Promise.allSettled(page.writes);
        this.browsers.get(page.browser)?.pages.delete(page.id);
        await step("session", () => this.release(page.browser));
        if (problems.length > 0)
          (this.deps.onProblem ?? console.warn)(
            // i18n-exempt: a diagnostics line, read by no person in the app
            `[live pages] page ${page.id} was not wholly ended: ${problems.join("; ")}`,
          );
        // Its id stays taken until it is heard gone, so a page opened under
        // the same id is never heard ready before this one is heard gone.
        this.pages.delete(page.id);
        this.deps.gone?.(page.id, why);
        if (this.pages.size === 0) this.deps.emptied?.();
      })(),
    );
    return page.ending;
  }
}
