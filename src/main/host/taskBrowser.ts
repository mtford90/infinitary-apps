import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { inEveryKept, signOutOfKept } from "@core/browser/keptSignOut";
import {
  type HostBrowserCookies,
  type HostBrowserOpen,
  type HostBrowserPage,
  type HostBrowserViewport,
  type HostCookie,
  type HostPageEvents,
  type HostPopup,
  type HostTaskBrowser,
  type InstalledBrowser,
} from "@core/host";
import { hostEnv } from "@core/hostEnv";
import { hostPlatform } from "@core/platform";
import { KEPT_PARTITION } from "@shared/taskBrowser";
import {
  app,
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  session as electronSession,
  type Session,
  type WebContents,
} from "electron";
import { deferCoreDisposal } from "../lifecycle";
import { type ChromeEngine, ChromeUnavailable, createChromeEngine } from "./chrome/chromeEngine";
import { findInstalledBrowser } from "./chrome/findChrome";
import { noteDocumentRequest } from "./documentRequest";
import { installedEngineOrder, openInEngine } from "./engineChoice";
import { systemClipboard } from "./pageClipboard";
import { cookieJar } from "./pageCookies";
import { pageNavigation } from "./pageNavigation";
import { grantsAllow, installPagePermissions } from "./pagePermissions";
import { allows, guardNavigations, PAGE_PREFERENCES, policyRequestOf } from "./pagePolicy";
import { AskGrants, type ProtocolPage, pageStorage } from "./pageProtocol";
import { protocolDriver } from "./protocolDriver";
import { installTaskBrowserGuard, refuseTaskPageAuthentication } from "./taskBrowserNetwork";
import {
  installSignInIdentity,
  ordinaryUserAgent,
  taskBrowserUserAgents,
} from "./taskBrowserRequestIdentity";
import { openWindowHostedPage } from "./windowHostedPage";

/**
 * The task browser's pages (docs/task-browser.md; docs/architecture.md
 * section 4, "The task browser"): one hidden window per task browser, each
 * with its own in-memory site data, sandboxed, with no preload and so no
 * app bridge, every permission and download refused, and no other window
 * it may open but a second page the core lets in. Every request the page
 * makes asks the core's `allow` before it leaves, and every connection that
 * is not to this Mac's own loopback goes through the browser's connection
 * guard (`src/core/browser/connectionGuard.ts`), the session's one proxy,
 * which it signs in to with the guard's own secret. A certificate that does
 * not verify, a site's sign-in box and a request for a client certificate
 * are refused and told to the core; nothing ever goes to the person's own
 * browser.
 *
 * The page is driven over the browser's own protocol, attached to this one
 * page and nothing else: its accessibility tree, real mouse and keyboard
 * input at a point, and its picture. Nothing the crewmate sends reaches
 * that protocol directly; the host runs a fixed list of commands for the
 * core. A hidden window, not a view in the app's window, because only a
 * window's own page paints and takes input while nobody can see it.
 *
 * The captain watches it the same way (docs/task-browser.md, "The view"):
 * the protocol's own picture stream of the page, one picture whenever it
 * changes, which the app's window draws. The page itself never enters the
 * app's window, so nothing native covers the app's own menus.
 *
 * These windows are not the app's: `appWindows()` (../windows.ts) leaves
 * them out, so no app push, reload or focus ever reaches one.
 */

const taskWindows = new WeakSet<BrowserWindow>();

export function isTaskBrowserWindow(win: BrowserWindow): boolean {
  return taskWindows.has(win);
}

/** Without the `persist:` prefix a partition's site data lives in memory only. */
const PARTITION_PREFIX = "fm-task-browser-";
/**
 * A task page's window: hidden, at the page's own size, never the app's.
 * Only the core resizes it, to the room the captain's maximized view gives
 * the page (docs/task-browser.md, "The view").
 */
function windowOptions(width: number, height: number): BrowserWindowConstructorOptions {
  return {
    show: false,
    width,
    height,
    useContentSize: true,
    frame: false,
    resizable: false,
    focusable: false,
    skipTaskbar: true,
    paintWhenInitiallyHidden: true,
  };
}

/**
 * Each page in the built-in engine's kept profile (`KEPT_PARTITION`), by its
 * contents' id: the browser it belongs to. Every browser opened in the
 * profile shares it; its hooks are set once and ask, for each request, the
 * browser whose page made it; a request no page of a browser made, such as a
 * service worker's, goes only where some browser in it would let it.
 */
const keptPages = new Map<number, HostBrowserOpen>();
let keptSession: { ses: Session; proxy?: string } | undefined;

function keptOpenOf(contents: WebContents | undefined | null): HostBrowserOpen | undefined {
  return contents ? keptPages.get(contents.id) : undefined;
}

/** The kept profile's session, its hooks set and its proxy the kept guard's. */
async function keptProfileSession(
  proxy: HostBrowserOpen["proxy"],
  electronAgent: string,
): Promise<Session> {
  if (!keptSession) {
    const ses = electronSession.fromPartition(KEPT_PARTITION);
    refuseEveryPermission(ses);
    installSignInIdentity(ses, electronAgent);
    ses.on("will-download", (event, item, contents) => {
      const open = keptOpenOf(contents);
      const target = open?.onDownload({
        url: item.getURL(),
        name: item.getFilename(),
        bytes: Math.max(0, item.getTotalBytes()),
      });
      if (!target) {
        event.preventDefault();
        return;
      }
      item.setSavePath(target.path);
      item.once("done", (_event, state) => target.done({ state, bytes: item.getReceivedBytes() }));
    });
    ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
      if (details.resourceType === "mainFrame" && details.webContents) {
        noteDocumentRequest(details.webContents, details.method);
      }
      const request = policyRequestOf(details);
      const open = keptOpenOf(details.webContents);
      const allowed = open
        ? allows(open.allow, request)
        : [...new Set(keptPages.values())].some((each) => allows(each.allow, request));
      callback({ cancel: !allowed });
    });
    ses.setSpellCheckerEnabled(false);
    keptSession = { ses };
  }
  const rules = `${proxy.host}:${proxy.port}`;
  if (keptSession.proxy !== rules) {
    await installTaskBrowserGuard(keptSession.ses, proxy);
    keptSession.proxy = rules;
  }
  return keptSession.ses;
}

/** What each page's browser was let use (docs/task-browser.md, "A site's asks"), by page. */
const pageGrants = new WeakMap<WebContents, AskGrants>();
/** Each session's browsers' grants: a permission check may name no page. */
const sessionGrants = new WeakMap<Session, Set<AskGrants>>();

/** Whether the page's browser, or with no page any browser of the session, was let use it. */
function granted(
  ses: Session,
  contents: WebContents | null,
  permission: string,
  origin: string,
  media: readonly string[],
): boolean {
  const own = contents ? pageGrants.get(contents) : undefined;
  const each = own ? [own] : contents ? [] : [...(sessionGrants.get(ses) ?? [])];
  return each.some((grants) => grantsAllow(grants, permission, origin, media));
}

function refuseEveryPermission(ses: Session): void {
  installPagePermissions(ses, (contents, name, origin, media) =>
    granted(ses, contents, name, origin, media),
  );
}

async function forgetAllInKeptProfile(): Promise<void> {
  const ses = keptSession?.ses ?? electronSession.fromPartition(KEPT_PARTITION);
  const jar = cookieJar(ses);
  await jar.remove(await jar.all());
  await ses.clearStorageData({
    storages: ["cookies", "localstorage", "indexdb", "cachestorage", "serviceworkers"],
  });
  await ses.clearCache();
}

/**
 * The built-in engine's kept profile's cookies, as a browser the captain
 * opened carries its named sign-in in or out (docs/task-browser.md, "A
 * browser you open"). Each write reaches the disk at once, so a crash
 * after it keeps what was carried.
 */
function keptCookieJar(): HostBrowserCookies {
  const ses = keptSession?.ses ?? electronSession.fromPartition(KEPT_PARTITION);
  const jar = cookieJar(ses);
  return {
    all: jar.all,
    set: async (cookies) => {
      await jar.set(cookies);
      await ses.cookies.flushStore();
    },
    remove: async (cookies) => {
      await jar.remove(cookies);
      await ses.cookies.flushStore();
    },
  };
}

/**
 * The built-in engine's kept profile, signed out of sites: the cookies the
 * core picks, and each origin's own site data.
 */
async function forgetInKeptProfile(
  pick: (cookies: readonly HostCookie[]) => HostCookie[],
  origins: readonly string[],
): Promise<void> {
  const ses = keptSession?.ses ?? electronSession.fromPartition(KEPT_PARTITION);
  await signOutOfKept(cookieJar(ses), pick, async () => {
    for (const origin of origins) {
      await ses.clearStorageData({
        origin,
        storages: ["localstorage", "indexdb", "cachestorage", "serviceworkers"],
      });
    }
  });
}

async function openKeptPage(
  input: HostBrowserOpen,
  electronAgent: string,
): Promise<HostBrowserPage> {
  await keptProfileSession(input.proxy, electronAgent);
  const win = new BrowserWindow({
    ...windowOptions(input.viewport.width, input.viewport.height),
    webPreferences: { partition: KEPT_PARTITION, ...PAGE_PREFERENCES },
  });
  keptPages.set(win.webContents.id, input);
  const mine = new Set<number>([win.webContents.id]);
  let ended = false;
  // The browser goes, and nothing of the profile with it.
  const end = (): void => {
    if (ended) return;
    ended = true;
    for (const id of mine) keptPages.delete(id);
  };
  await win.webContents.loadURL("about:blank");
  try {
    return await drivePage(win, input, input, input.viewport, end, (contents) => {
      keptPages.set(contents.id, input);
      mine.add(contents.id);
    });
  } catch (error) {
    if (!win.isDestroyed()) win.destroy();
    end();
    throw error;
  }
}

async function openTaskPage(
  input: HostBrowserOpen,
  electronAgent: string,
): Promise<HostBrowserPage> {
  if (input.kept) return openKeptPage(input, electronAgent);
  const { width, height } = input.viewport;
  const partition = `${PARTITION_PREFIX}${randomUUID()}`;
  const ses = electronSession.fromPartition(partition);
  refuseEveryPermission(ses);
  installSignInIdentity(ses, electronAgent);
  // A download goes where the core says, in the task's evidence folder, or
  // nowhere (docs/task-browser.md, "A download"); one still running when
  // the browser goes is cancelled.
  const downloads = new Set<Electron.DownloadItem>();
  ses.on("will-download", (event, item) => {
    const target = input.onDownload({
      url: item.getURL(),
      name: item.getFilename(),
      bytes: Math.max(0, item.getTotalBytes()),
    });
    if (!target) {
      event.preventDefault();
      return;
    }
    item.setSavePath(target.path);
    downloads.add(item);
    item.once("done", (_event, state) => {
      downloads.delete(item);
      target.done({ state, bytes: item.getReceivedBytes() });
    });
  });
  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    if (details.resourceType === "mainFrame" && details.webContents) {
      noteDocumentRequest(details.webContents, details.method);
    }
    callback({ cancel: !allows(input.allow, policyRequestOf(details)) });
  });
  // Every connection off this Mac's loopback goes through the browser's own
  // guard, which connects only to a public address it checked; loopback,
  // which the browser never resolves through a name server, goes direct.
  const forgetGuard = await installTaskBrowserGuard(ses, input.proxy);
  ses.setSpellCheckerEnabled(false);

  const win = new BrowserWindow({
    ...windowOptions(width, height),
    webPreferences: { partition, ...PAGE_PREFERENCES },
  });
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    forgetGuard();
    for (const item of [...downloads]) item.cancel();
    ses.webRequest.onBeforeRequest(null);
    ses.webRequest.onBeforeSendHeaders(null);
    void ses.clearStorageData().catch(() => undefined);
    void ses.clearCache().catch(() => undefined);
    void ses.clearAuthCache().catch(() => undefined);
  };
  await win.webContents.loadURL("about:blank");
  try {
    return await drivePage(win, input, input, input.viewport, end);
  } catch (error) {
    if (!win.isDestroyed()) win.destroy();
    end();
    throw error;
  }
}

/**
 * Drive one page of a task browser: its first, or a second one a page
 * opened (`end` absent). Its events go to the core; its session's policy,
 * proxy and refusals are the browser's (`open`).
 */
async function drivePage(
  win: BrowserWindow,
  events: HostPageEvents,
  open: HostBrowserOpen,
  viewport: HostBrowserViewport,
  end?: () => void,
  joined?: (contents: WebContents) => void,
  grants: AskGrants = new AskGrants(),
): Promise<HostBrowserPage> {
  taskWindows.add(win);
  const contents = win.webContents;
  // A page another page opened is let use what its browser was.
  pageGrants.set(contents, grants);
  const inSession = sessionGrants.get(contents.session) ?? new Set<AskGrants>();
  inSession.add(grants);
  sessionGrants.set(contents.session, inSession);
  // The browser's grants leave its session with its first page.
  const leaveSession = (): void => {
    if (end) inSession.delete(grants);
  };
  // The page sees an ordinary browser, not this app's name and version.
  contents.setUserAgent(ordinaryUserAgent(contents.getUserAgent()));
  // WebRTC reaches its peers only through the proxy, so never around the guard.
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  guardNavigations(contents, open.allow);
  refuseTaskPageAuthentication(contents, open.onRefused);
  // A page another page opens joins the browser when the core lets it: a
  // hidden window of the same session, so its opener and sign-in carry.
  const popups: HostPopup[] = [];
  contents.setWindowOpenHandler(({ url }) => {
    const popup = events.onPopup(url);
    if (!popup) return { action: "deny" };
    popups.push(popup);
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        ...windowOptions(popup.viewport.width, popup.viewport.height),
        webPreferences: { ...PAGE_PREFERENCES },
      },
    };
  });
  contents.on("did-create-window", (child) => {
    const popup = popups.shift();
    if (!popup) {
      child.destroy();
      return;
    }
    // A page of a browser in the kept profile is that browser's too.
    joined?.(child.webContents);
    void drivePage(child, popup.events, open, popup.viewport, undefined, joined, grants).then(
      (page) => popup.opened(page),
      () => {
        if (!child.isDestroyed()) child.destroy();
      },
    );
  });

  const protocol = contents.debugger;
  protocol.attach("1.3");
  const shared: ProtocolPage = {
    // A frame from another site is a target of its own, reached through its own session.
    sendTo: async <T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>,
      sessionId?: string,
    ): Promise<T> => (await protocol.sendCommand(method, params, sessionId)) as T,
    events,
    onRefused: open.onRefused,
    allow: open.allow,
    grants,
    alive: () => !contents.isDestroyed(),
    url: () => (contents.isDestroyed() ? "" : contents.getURL()),
    clipboard: systemClipboard,
  };
  const driver = protocolDriver(shared, viewport);
  protocol.on("message", (_event, method, params: Record<string, unknown>, sessionId?: string) =>
    driver.message(method, params, sessionId || undefined),
  );
  await driver.prepare();

  const { end: endNavigation, ...navigation } = pageNavigation(contents);
  let lastNav = "";
  contents.on("did-navigate", (_event, url) => {
    // A full load is a new document even at the same address, so refs from
    // before a reload are gone.
    lastNav = url;
    events.onNavigated(url);
  });
  // A same-document move (history.pushState, a site's own navigation) does
  // not load a new document, and did-navigate does not fire for it. The
  // same address twice is one move.
  // A load the browser refused or could not make shows its own error page at
  // that address; a load replaced by another (-3) leaves the page where it was.
  contents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
    if (isMainFrame && code !== -3) events.onLoadFailed(url);
  });
  contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    if (!isMainFrame || url === lastNav) return;
    lastNav = url;
    events.onNavigated(url, true);
  });
  contents.on("render-process-gone", (_event, details) => events.onGone(details.reason));
  let closed = false;
  // A page another page opened may close itself, as a bank's check does once
  // it is answered; the first page goes with its browser.
  win.on("closed", () => {
    if (!closed && !end) events.onClosed();
    closed = true;
    endNavigation();
    driver.end();
    leaveSession();
  });

  return {
    cookies: cookieJar(contents.session),
    storage: pageStorage(driver.send, true, (origin) =>
      contents.session.clearStorageData({ origin, storages: ["localstorage"] }),
    ),
    session: pageStorage(driver.send, false, async () => undefined),
    url: () => (contents.isDestroyed() ? "" : contents.getURL()),
    title: () => (contents.isDestroyed() ? "" : contents.getTitle()),
    ...navigation,
    ...driver.commands,
    watch: driver.watch,
    resize: (next) =>
      driver.resize(next, () => {
        if (!win.isDestroyed()) win.setContentSize(next.width, next.height);
      }),
    revokeAsks: () => grants.revoke(),
    allowCopies: () => grants.holdWrites(),
    close: () => {
      if (closed) return;
      closed = true;
      endNavigation();
      driver.end();
      leaveSession();
      try {
        if (!contents.isDestroyed() && protocol.isAttached()) protocol.detach();
      } catch {
        // A page that is already gone has no protocol left to detach.
      }
      if (!win.isDestroyed()) win.destroy();
      end?.();
    },
  };
}

/**
 * The desktop's task browser: a fresh page per open, in the engine this
 * computer chooses for it ("./engineChoice.ts"): the built-in engine's
 * hidden window, or an installed browser's when an internal trial selects it
 * and it can open. `chooseFiles` and `chooseSave` are the captain's own
 * pickers, over the app's window; a computer that runs work with no window
 * of the app's has neither.
 */
export function createTaskBrowserHost(
  chooseFiles?: HostTaskBrowser["chooseFiles"],
  chooseSave?: HostTaskBrowser["chooseSave"],
): HostTaskBrowser {
  // A page a website opens loads its first document with the identity its
  // renderer and session start from: Electron's per-page override does not
  // reach it (electron/electron#45897), and the page's protocol reaches a
  // page with no opener only after that document commits. So the ordinary
  // identity is Electron's fallback, set before any page opens. The app's
  // own windows show only its own files, which do not read it.
  const agents = taskBrowserUserAgents(app.userAgentFallback);
  const electronAgent = agents.electron;
  app.userAgentFallback = agents.ordinary;
  const installed = installedEngineOrder(process.env).map((kind) => ({
    kind,
    empty: chromeEngine(kind),
    // A separate process routes the kept default context through its own guard.
    kept: chromeEngine(kind, { kept: true }),
  }));
  return {
    ...(installed.length === 0 ? { openWindowTrial: openWindowHostedPage } : {}),
    open: (input) => {
      return openInEngine(input, {
        installed: installed.map(({ kind, empty, kept }) => ({
          kind,
          open: (input.kept ? kept : empty).open,
        })),
        builtIn: (page) => openTaskPage(page, electronAgent),
        declined: (error) =>
          error instanceof ChromeUnavailable ? { reason: error.reason } : undefined,
        log: (line) => console.info(line),
      });
    },
    ...(chooseFiles ? { chooseFiles } : {}),
    ...(chooseSave ? { chooseSave } : {}),
    kept: {
      // Each engine keeps separate sign-ins, even after the preferred engine changes.
      forget: (pick, origins) =>
        inEveryKept([
          () => forgetInKeptProfile(pick, origins),
          ...installed.map(
            ({ kept }) =>
              async () =>
                kept.forget?.(pick, origins),
          ),
        ]),
      forgetAll: () =>
        inEveryKept([
          forgetAllInKeptProfile,
          ...(["chrome", "edge"] as const).map((kind) => async () => {
            const forget = installed.find((entry) => entry.kind === kind)?.kept.forgetAll;
            if (forget) await forget();
            else await rm(keptBrowserProfile(kind), { recursive: true, force: true });
          }),
        ]),
      cookies: keptCookieJar,
    },
  };
}

/** An installed browser's kept profile folder under the app's data (docs/task-browser.md, "Signed-in sites"). */
function keptBrowserProfile(browser: InstalledBrowser): string {
  return join(app.getPath("userData"), `task-browser-${browser}-kept`);
}

/**
 * An installed browser, in a profile folder under the app's data,
 * ended with the app: the empty contexts' Chrome, or the kept profile's.
 */
function chromeEngine(browser: InstalledBrowser, options: { kept?: true } = {}): ChromeEngine {
  const data = app.getPath("userData");
  const engine = createChromeEngine({
    browser,
    executable: () => findInstalledBrowser(browser, hostPlatform(), process.env, homedir()),
    platform: hostPlatform(),
    profileDir: options.kept ? keptBrowserProfile(browser) : join(data, `task-browser-${browser}`),
    downloadsDir: join(
      app.getPath("temp"),
      `infinitary-task-downloads-${process.pid}-${browser}${options.kept ? "-kept" : ""}`,
    ),
    env: () => hostEnv(),
    clipboard: systemClipboard,
    log: (line) => console.info(line),
    claims: (url) => app.getApplicationNameForProtocol(url) !== "",
    ...options,
  });
  // The quit waits until Chrome has let go of its profile under the app's data,
  // so nothing writes there once the app is gone.
  deferCoreDisposal(app, () => engine.stop());
  // A source build lets its journeys read Chrome's pages as they read the
  // built-in engine's through Electron (docs/task-browser.md, "Tests"); a
  // packaged app publishes nothing.
  if (!app.isPackaged) {
    const shared = globalThis as typeof globalThis & { [CHROME_ENGINES]?: Set<ChromeEngine> };
    shared[CHROME_ENGINES] ??= new Set();
    shared[CHROME_ENGINES].add(engine);
  }
  return engine;
}

/** Where a source build keeps its Chrome engines for its journeys: `globalThis[Symbol.for(...)]`. */
export const CHROME_ENGINES = Symbol.for("infinitary.taskBrowser.chromeEngines");
