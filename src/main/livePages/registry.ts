import {
  BrowserWindow,
  type Rectangle,
  type Session,
  type WebContents,
  WebContentsView,
} from "electron";
import { PAGE_PREFERENCES } from "../host/taskBrowser";
import { isLivePageOwner, markLivePageOwner } from "./owners";
import { type PageRelay, type RelayRefusal, startPageRelay } from "./pageRelay";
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
};

type Browser = { session: LivePageSession; pages: Set<string> };

type Page = {
  id: string;
  browser: string;
  viewport: LivePageViewport;
  view: WebContentsView;
  contents: WebContents;
  owner: BrowserWindow;
  relay: PageRelay | null;
  /** The window it is drawn in, or null while its owner keeps it. */
  shownIn: BrowserWindow | null;
  /** Holds back the person's input: keys at the page, the mouse at its shield. */
  fenced: boolean;
  shield: WebContentsView | null;
  ending: Promise<void> | null;
  /** Undoes every listener the page set on its own contents. */
  unfollow: () => void;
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

  constructor(private readonly deps: LivePagesDeps) {}

  size(): number {
    return this.pages.size;
  }

  ids(): string[] {
    return [...this.pages.keys()];
  }

  /** The relay endpoint of a new page once its first document loaded; hand it only to its background. */
  async open(spec: LivePageSpec): Promise<{ endpoint: string }> {
    if (this.pages.has(spec.page)) throw new Error(`live page ${spec.page} is already open`);
    const browser = this.browserFor(spec);
    const { width, height } = spec.viewport;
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
      webPreferences: { partition: browser.session.partition, ...PAGE_PREFERENCES },
    });
    markLivePageOwner(owner);
    const view = new WebContentsView({
      webPreferences: { partition: browser.session.partition, ...PAGE_PREFERENCES },
    });
    view.setBounds({ x: 0, y: 0, width, height });
    owner.contentView.addChildView(view);
    const contents = view.webContents;
    const page: Page = {
      id: spec.page,
      browser: spec.browser,
      viewport: spec.viewport,
      view,
      contents,
      owner,
      relay: null,
      shownIn: null,
      fenced: true,
      shield: null,
      ending: null,
      unfollow: () => undefined,
    };
    this.pages.set(page.id, page);
    browser.pages.add(page.id);
    page.unfollow = this.follow(page);
    try {
      await contents.loadURL("about:blank");
      contents.debugger.attach("1.3");
      page.relay = await startPageRelay({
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
        onClientGone: () => void this.end(page, "client-gone"),
        onRefused: (refusal) => this.deps.refused?.(page.id, refusal),
        ...(this.deps.connectWithinMs ? { connectWithinMs: this.deps.connectWithinMs } : {}),
      });
    } catch (error) {
      await this.end(page, "closed");
      throw error;
    }
    if (page.ending) throw new Error(`live page ${spec.page} ended while it opened`);
    this.deps.ready?.(page.id);
    return { endpoint: page.relay.endpoint };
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
    this.unfollowWindow(win);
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

  close(id: string): Promise<void> {
    const page = this.pages.get(id);
    return page ? this.end(page, "closed") : Promise.resolve();
  }

  async closeAll(why: LivePageEnd = "closed"): Promise<void> {
    await Promise.all([...this.pages.values()].map((page) => this.end(page, why)));
  }

  private browserFor(spec: LivePageSpec): Browser {
    const known = this.browsers.get(spec.browser);
    if (known) return known;
    const browser = {
      session: openLivePageSession(this.deps.fromPartition, spec.allow),
      pages: new Set<string>(),
    };
    this.browsers.set(spec.browser, browser);
    return browser;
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
    const park = (): void => this.park(win);
    const navigated = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
      if (details.isMainFrame && !details.isSameDocument) park();
    };
    win.on("close", park);
    win.on("closed", park);
    win.webContents.on("did-start-navigation", navigated);
    win.webContents.on("render-process-gone", park);
    this.windows.set(win, () => {
      win.off("close", park);
      win.off("closed", park);
      if (win.webContents.isDestroyed()) return;
      win.webContents.off("did-start-navigation", navigated);
      win.webContents.off("render-process-gone", park);
    });
  }

  private unfollowWindow(win: BrowserWindow): void {
    const unfollow = this.windows.get(win);
    if (!unfollow) return;
    for (const page of this.pages.values()) if (page.shownIn === win) return;
    this.windows.delete(win);
    unfollow();
  }

  private keep(page: Page): void {
    const from = page.shownIn;
    this.detach(page);
    if (!page.owner.isDestroyed()) {
      page.owner.contentView.addChildView(page.view);
      page.view.setBounds({ x: 0, y: 0, ...page.viewport });
    }
    if (from) this.unfollowWindow(from);
  }

  /** Takes the page and its shield off whichever window holds them. */
  private detach(page: Page): void {
    const parent = page.shownIn ?? page.owner;
    if (!parent.isDestroyed()) {
      parent.contentView.removeChildView(page.view);
      if (page.shield) parent.contentView.removeChildView(page.shield);
    }
    page.shownIn = null;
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

  /** Ends a page once: relay, listeners, debugger, views, owner, and its browser's session with its last page. */
  private end(page: Page, why: LivePageEnd): Promise<void> {
    if (page.ending) return page.ending;
    page.ending = (async () => {
      const from = page.shownIn;
      await page.relay?.close();
      page.unfollow();
      if (!page.contents.isDestroyed()) {
        if (page.contents.debugger.isAttached()) {
          try {
            page.contents.debugger.detach();
          } catch {
            // Already detached by the page's own end.
          }
        }
      }
      this.detach(page);
      if (from) this.unfollowWindow(from);
      if (page.shield && !page.shield.webContents.isDestroyed()) page.shield.webContents.close();
      if (!page.contents.isDestroyed()) page.contents.close();
      if (!page.owner.isDestroyed()) page.owner.destroy();
      this.pages.delete(page.id);
      const browser = this.browsers.get(page.browser);
      browser?.pages.delete(page.id);
      if (browser && browser.pages.size === 0) {
        this.browsers.delete(page.browser);
        await browser.session.end();
      }
      this.deps.gone?.(page.id, why);
      if (this.pages.size === 0) this.deps.emptied?.();
    })();
    return page.ending;
  }
}
