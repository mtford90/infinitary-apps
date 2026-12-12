import { HERE } from "@shared/deviceNames";
import * as m from "@shared/i18n/messages.generated";
import {
  type BrowserLaunchedSignIn,
  type OfferedSignIn,
  SAVED_SIGN_IN_FAILED_WORDS,
  SAVED_SIGN_INS_PER_TASK,
  type SavedSignIn,
  type TaskBrowserCommandResult,
  type TaskBrowserFact,
  type TaskBrowserHandle,
} from "@shared/taskBrowser";
import {
  FORM_RESEND,
  type HostBrowserCookies,
  type HostCookie,
  type HostLoadOutcome,
} from "../host";
import {
  addressOf,
  type Browser,
  type BrowsersCore,
  loadOwn,
  siteNamed,
  siteOf,
} from "./browserRecord";
import { browserCommand } from "./commandWords";
import {
  cookiesOfSite,
  namesPage,
  type SignedInSite,
  sameSignInSite,
  signedInSiteOf,
  signInSite,
  siteOrigins,
  type WebSignIns,
} from "./webSignIns";

/**
 * Where a computer's task browsers keep the list of signed-in sites
 * (docs/task-browser.md, "Signed-in sites"): its own `WebSignIns`, on the
 * home and on each computer that runs work alike.
 */
export type SignInStore = Pick<
  WebSignIns,
  | "list"
  | "records"
  | "get"
  | "find"
  | "record"
  | "opened"
  | "remove"
  | "putBack"
  | "markFailed"
  | "allowAutomatic"
>;

/**
 * How long a browser the captain opened waits for its page's cookies when it
 * carries a kept sign-in out (`keepLaunched`): past it, it carries nothing
 * from that read, so a stalled read never holds its Close.
 */
export const KEEP_READ_MS = 5_000;

/** Whether an address is a web page's, whose site an allowance names. */
function isWebAddress(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** Whether two cookies are one in a browser's jar, which keeps one per name, domain and path. */
function sameCookie(a: HostCookie, b: HostCookie): boolean {
  return a.name === b.name && a.domain === b.domain && a.path === b.path;
}

/** Each cookie once, where two sites' cookies overlap (a parent's cookie both share). */
function distinct(cookies: readonly HostCookie[]): HostCookie[] {
  return cookies.filter((cookie, at) => cookies.findIndex((one) => sameCookie(one, cookie)) === at);
}

/**
 * The signed-in site a request card may offer for the browser a fact reads
 * (docs/task-browser.md, "Signed-in sites"): the one the fact offers while
 * its request waits, when the card names the site the browser is on. The
 * same rule wherever the browser runs: the fact is all it reads.
 */
export function offeredSignIn(
  fact: TaskBrowserFact | undefined,
  site: string,
): OfferedSignIn | undefined {
  if (fact?.state !== "open" || !fact.offer) return undefined;
  return siteNamed(site) === fact.site.toLowerCase() ? fact.offer : undefined;
}

/** The page a kept sign-in opened on, when that is another name than the sign-in's own. */
function pageAt(kept: string, page: string, words: string): string {
  return signInSite(kept) === signInSite(page) ? "" : `${words}${page}`;
}

/**
 * The task's timeline line once its crewmate said a signed-in site did not
 * sign its page in: the kept sign-in the captain chose, and the page it
 * opened on when that is another name, such as a shared sign-in page.
 */
export function failedSignInNote(kept: string, page: string): string {
  return `said your sign-in at ${kept} did not sign its page${pageAt(kept, page, " at ")} in`;
}

/**
 * The signed-in sites a computer keeps, as its task browsers use them
 * (docs/task-browser.md, "Signed-in sites"). The sign-ins themselves stay
 * in the computer's kept profile, one per engine, and nothing of them is
 * copied anywhere. A browser starts in its own empty context; it opens in
 * the kept profile when the captain takes it to sign in, when the captain
 * lets it use a site on its request card, or when its crewmate opens a site whose
 * rule lets tasks use it without asking. There its pages open only the
 * sites it may use and the sign-in pages passed through on the way; any
 * other site opens in an empty context again. Remove signs the site out
 * of the kept profile. A browser the captain opened never opens there: the
 * one sign-in they name crosses between the kept profile and its own
 * private context as cookies (docs/task-browser.md, "A browser you open").
 */
export class SavedSignInGrants {
  /** Browsers held by the captain when Remove ran, reconciled once Return control finishes. */
  private readonly pendingReturn = new WeakSet<Browser>();
  /** Browsers the captain opened whose sign-in may still be writing to the kept profile, ended ones too (`keepLaunched`). */
  private readonly carries = new Set<Browser>();
  /** How many Remove alls have started, so a Remove that began before one puts no entry back after it. */
  private emptied = 0;

  constructor(private readonly core: BrowsersCore) {}

  /** The signed-in sites this computer keeps, by site, as Settings lists them. */
  list(): SavedSignIn[] {
    return this.core.options.signIns?.list() ?? [];
  }

  /**
   * The signed-in site a request card may offer, as the browser's fact
   * carries it while its crewmate holds it: the one kept for the page's site,
   * unless the browser may use it already - then the kept sign-in has ended
   * and the captain signs in - or the captain's own click opened it.
   */
  offerOf(browser: Browser): { offer?: OfferedSignIn } {
    if (browser.captains) return {};
    const address = addressOf(browser, browser.current);
    if (!isWebAddress(address)) return {};
    const record = this.find(browser, siteOf(address));
    if (!record || [...browser.saved.values()].includes(record.id)) return {};
    return {
      offer: {
        site: record.site,
        savedAt: record.savedAt,
        ...(record.failedAt !== undefined ? { failedAt: record.failedAt } : {}),
      },
    };
  }

  /**
   * The captain's rule for the page's site, as the browser's fact carries it
   * while the captain holds it in the kept profile: the entry this computer
   * keeps, so the Return control question starts from the rule chosen on the
   * computer the browser runs on. Absent while this computer lists none.
   * With it, the wider site the question names when the page's cookies
   * cover a name above the page's (`keepAs`, read by `readKeepAs`).
   */
  ruleOf(browser: Browser): { rule?: "ask" | "automatic"; keepAs?: string } {
    if (!browser.kept || browser.control !== "captain") return {};
    const address = addressOf(browser, browser.current);
    if (!isWebAddress(address)) return {};
    const site = signInSite(siteOf(address));
    const keepAs =
      browser.keepAs && browser.keepAs !== site && namesPage(browser.keepAs, site)
        ? browser.keepAs
        : undefined;
    const record = this.find(browser, site);
    return {
      ...(record ? { rule: record.automatic ? ("automatic" as const) : ("ask" as const) } : {}),
      ...(keepAs ? { keepAs } : {}),
    };
  }

  /**
   * The site the captain's page would keep its sign-in under, read from the
   * cookies it sends now, for the Return control question to name; the
   * browser's fact moves when it changes.
   */
  async readKeepAs(taskId: string, browser: Browser): Promise<void> {
    if (!browser.kept || browser.control !== "captain") return;
    const address = addressOf(browser, browser.current);
    if (!isWebAddress(address)) return;
    const pageSite = signInSite(siteOf(address));
    const cookies = await browser.current.page.cookies.all().catch(() => undefined);
    if (!cookies || this.core.browsers.get(taskId) !== browser) return;
    const keepAs = signedInSiteOf(pageSite, cookiesOfSite(cookies, pageSite));
    if (keepAs === browser.keepAs) return;
    browser.keepAs = keepAs;
    this.core.options.onChange?.(taskId);
  }

  /**
   * The entry a page at `site` may be signed in by (`WebSignIns.find`), the
   * one covering the browser's first address first; nothing when this
   * computer keeps none or its list cannot be read.
   */
  private find(browser: Browser, site: string): SignedInSite | undefined {
    try {
      return this.core.options.signIns?.find(site, siteOf(browser.firstUrl));
    } catch {
      return undefined;
    }
  }

  offerFor(taskId: string, site: string): OfferedSignIn | undefined {
    const browser = this.core.browsers.get(taskId);
    const offer = browser ? this.offerOf(browser).offer : undefined;
    if (!browser || !offer) return undefined;
    return siteNamed(site) === siteOf(addressOf(browser, browser.current)).toLowerCase()
      ? offer
      : undefined;
  }

  /**
   * The crewmate said on its request card that the signed-in site its
   * browser was given did not sign the page in: that entry keeps the mark,
   * and the task's timeline says so. The entry is found as the offer finds
   * it - by its own site or by the sign-in pages it passed through - among
   * the entries this browser was given, and only one is marked: its own
   * site first, then one covering the browser's first address, then the one
   * given last. False when the browser uses none for the site, or that
   * entry was removed or replaced since.
   */
  markFailed(taskId: string, site: string): boolean {
    const key = siteNamed(site);
    const browser = this.core.browsers.get(taskId);
    const store = this.core.options.signIns;
    if (!browser || !store || browser.saved.size === 0) return false;
    let records: SignedInSite[];
    try {
      records = store.records();
    } catch {
      return false;
    }
    const first = siteOf(browser.firstUrl);
    const covers = (record: SignedInSite, one: string): boolean =>
      sameSignInSite(record.site, one) ||
      (record.via ?? []).some((via) => sameSignInSite(via, one));
    const given = [...browser.saved.values()]
      .map((id, order) => ({ record: records.find((one) => one.id === id), order }))
      .filter(
        (entry): entry is { record: SignedInSite; order: number } =>
          entry.record !== undefined && covers(entry.record, key),
      );
    const rank = ({ record }: { record: SignedInSite }): number =>
      (sameSignInSite(record.site, key) ? 2 : 0) + (first && covers(record, first) ? 1 : 0);
    const chosen = given.sort((a, b) => rank(b) - rank(a) || b.order - a.order)[0]?.record;
    if (!chosen || !store.markFailed(chosen.site, chosen.id)) return false;
    this.core.options.note?.(taskId, failedSignInNote(chosen.site, key));
    return true;
  }

  /** Whether the browser may open this address in the kept profile. */
  allows(browser: Browser, url: string): boolean {
    if (browser.control === "captain" || browser.control === "taking") return true;
    if (!isWebAddress(url)) return true;
    const site = siteOf(url);
    return [...browser.saved.keys(), ...(browser.passed ?? [])].some((allowed) =>
      sameSignInSite(allowed, site),
    );
  }

  /**
   * A kept page's own navigation, checked as it starts: one to a site the
   * browser may not use there is refused, and the browser opens it in an
   * empty context of its own once the command running ends.
   */
  keptMayOpen(taskId: string, browser: Browser, url: string): boolean {
    if (this.allows(browser, url)) return true;
    void this.core.serial(taskId, () => this.leaveKept(taskId, browser, url));
    return false;
  }

  /** The captain went to a page while signing in, in the kept profile: the task may open its site too. */
  passedThrough(browser: Browser, url: string): void {
    if (!isWebAddress(url)) return;
    browser.passed ??= new Set();
    browser.passed.add(signInSite(siteOf(url)));
  }

  /**
   * A page the crewmate's browser opened in the kept profile: a name under
   * a signed-in site it may use joins that entry's opened names, so the
   * captain's Remove clears its page storage too.
   */
  openedKept(browser: Browser, url: string): void {
    const store = this.core.options.signIns;
    if (!store || !isWebAddress(url) || browser.saved.size === 0) return;
    const site = signInSite(siteOf(url));
    const id = [...browser.saved].find(([saved]) => sameSignInSite(saved, site))?.[1];
    if (!id) return;
    try {
      store.opened(id, site);
    } catch {
      // A list that cannot be written now leaves the name for the next page it opens.
    }
  }

  /**
   * Where the crewmate's own open of `url` loads (docs/task-browser.md,
   * "Signed-in sites"): out of the kept profile for a site its task may not
   * use there, into it for one it may - one it was given, or one whose rule
   * lets tasks use it without asking - and otherwise where it is. The
   * outcome of a load in the other profile, or nothing to load it here.
   */
  async openIn(
    taskId: string,
    browser: Browser,
    url: string,
  ): Promise<HostLoadOutcome | undefined> {
    if (browser.control !== "crewmate") return undefined;
    if (browser.kept) {
      if (this.allows(browser, url)) return undefined;
      return this.move(taskId, browser, false, url);
    }
    if (!isWebAddress(url) || browser.captains) return undefined;
    const site = signInSite(siteOf(url));
    if ([...browser.saved.keys()].some((allowed) => sameSignInSite(allowed, site))) {
      browser.passed = new Set([...(browser.passed ?? []), ...this.viaOf(browser)]);
      return this.move(taskId, browser, true, url);
    }
    if (browser.saved.size >= SAVED_SIGN_INS_PER_TASK || browser.automaticTried?.has(site)) {
      return undefined;
    }
    browser.automaticTried ??= new Set();
    browser.automaticTried.add(site);
    const record = this.find(browser, site);
    if (!record?.automatic) return undefined;
    browser.saved.set(record.site, record.id);
    this.recomputePassed(browser);
    const outcome = await this.move(taskId, browser, true, url);
    if (!outcome) {
      browser.saved.delete(record.site);
      browser.passed = undefined;
      return undefined;
    }
    browser.notices.notice = `The captain lets tasks use the sign-in kept for ${record.site} on ${HERE.this} without asking, so this browser opened it in the kept profile. Take a fresh look; this never authorizes a payment or final submission. ${SAVED_SIGN_IN_FAILED_WORDS}`;
    this.core.options.note?.(
      taskId,
      `used your sign-in at ${record.site}, as your rule for it allows`,
    );
    this.core.options.onChange?.(taskId);
    return outcome;
  }

  /** The sign-in pages the entries a browser was given passed through, which its pages may open beside them. */
  private viaOf(browser: Browser): string[] {
    let records: SignedInSite[];
    try {
      records = this.core.options.signIns?.records() ?? [];
    } catch {
      return [];
    }
    const ids = new Set(browser.saved.values());
    return records.filter((record) => ids.has(record.id)).flatMap((record) => record.via ?? []);
  }

  /**
   * The sign-in kept on this computer a browser the captain opened may use at
   * its page's site (docs/task-browser.md, "A browser you open"): offered
   * only to them, never used until they choose it, and not while it uses it.
   */
  launchedOffer(browser: Browser): { offer?: OfferedSignIn } {
    if (!browser.launched || browser.keeping || !this.launchedCarries(browser)) return {};
    const address = addressOf(browser, browser.current);
    if (!isWebAddress(address)) return {};
    const record = this.find(browser, siteOf(address));
    if (!record || [...browser.saved.values()].includes(record.id)) return {};
    return { offer: { site: record.site, savedAt: record.savedAt } };
  }

  /**
   * The captain's Use my sign-in in a browser they opened
   * (docs/task-browser.md, "A browser you open"): the named sign-in's
   * cookies - its site's and those of the sign-in pages it passed through -
   * are read from the built-in engine's kept profile into its own private
   * context, and its page loads again, signed in. Nothing else of the
   * kept profile reaches it, and nothing of its pages reaches the kept profile.
   */
  async signInLaunched(
    taskId: string,
    browser: Browser,
    shown: Extract<BrowserLaunchedSignIn, { choice: "use" }>,
  ): Promise<TaskBrowserCommandResult> {
    const gone = { ok: false as const, text: m.cardBrowserLaunchGone() };
    if (this.core.browsers.get(taskId) !== browser) return gone;
    const address = addressOf(browser, browser.current);
    if (!isWebAddress(address)) return { ok: false, text: m.cardBrowserLaunchNoSite() };
    // Only the sign-in the captain chose, for the page they saw it beside.
    if (siteOf(address) !== shown.page) return { ok: false, text: m.cardBrowserLaunchMoved() };
    const record = this.find(browser, siteOf(address));
    const none = { ok: false as const, text: m.cardBrowserLaunchNoSignIn({ site: shown.page }) };
    if (!record) return none;
    if (record.site !== shown.site || record.savedAt !== shown.savedAt) {
      return { ok: false, text: m.cardBrowserLaunchMoved() };
    }
    const kept = this.keptCookies(browser);
    if (!kept) return { ok: false, text: m.cardBrowserLaunchNoProfile() };
    // Granted before anything waits, so a Remove meanwhile finds this browser and ends it.
    browser.saved.set(record.site, record.id);
    const sites = [record.site, ...(record.via ?? [])];
    try {
      const all = await kept.all();
      const own = distinct(sites.flatMap((one) => cookiesOfSite(all, one)));
      if (this.core.browsers.get(taskId) !== browser) return gone;
      if (browser.saved.get(record.site) !== record.id) return none;
      if (own.length === 0) {
        browser.saved.delete(record.site);
        return none;
      }
      await browser.current.page.cookies.set(own);
    } catch {
      if (browser.saved.get(record.site) === record.id) browser.saved.delete(record.site);
      return { ok: false, text: m.cardBrowserLaunchNoProfile() };
    }
    if (this.core.browsers.get(taskId) !== browser) return gone;
    await loadOwn(browser.current, browser.current.page.reload()).catch(() => undefined);
    if (this.core.browsers.get(taskId) !== browser) return gone;
    this.core.options.onChange?.(taskId);
    return { ok: true };
  }

  /**
   * The captain's Keep my sign-in in a browser they opened: what they sign
   * in to at the site stays on this computer once the browser carries it
   * out (`keepLaunched`), and Settings removes it. Its pages stay in its own
   * private context.
   */
  async keepForLaunched(
    taskId: string,
    browser: Browser,
    shown: Extract<BrowserLaunchedSignIn, { choice: "keep" }>,
  ): Promise<TaskBrowserCommandResult> {
    if (this.core.browsers.get(taskId) !== browser) {
      return { ok: false, text: m.cardBrowserLaunchGone() };
    }
    const address = addressOf(browser, browser.current);
    if (!isWebAddress(address)) return { ok: false, text: m.cardBrowserLaunchNoSite() };
    // Only the site the captain chose to keep, as their view named it.
    if (siteOf(address) !== shown.page) return { ok: false, text: m.cardBrowserLaunchMoved() };
    if (!this.launchedCarries(browser)) {
      return { ok: false, text: m.cardBrowserLaunchNoProfile() };
    }
    browser.keeping = signInSite(siteOf(address));
    this.core.options.onChange?.(taskId);
    return { ok: true };
  }

  /**
   * A browser the captain opened carries the sign-in they chose to keep out
   * to the built-in engine's kept profile (docs/task-browser.md, "A browser
   * you open"), as its page moves and once more as it closes, wherever its page
   * is then: the named site's cookies are read from its private context at
   * once, and their write to the kept profile follows, one after another,
   * and goes on after the browser ends, so its end never waits for it. Only
   * the named site's cookies cross, and none another kept sign-in's site
   * also receives (a parent name's), which stays as the kept profile holds
   * it; the write adds and updates, and removes nothing. The site is listed
   * by the rule this computer already has for it once a cookie crossed.
   * Resolves once the page's cookies are read, or after `KEEP_READ_MS` with
   * nothing read, so a stalled read never holds a Close; a read that answers
   * after that, or once the browser is gone (a quit or a home stop), carries
   * nothing.
   */
  keepLaunched(taskId: string, browser: Browser): Promise<void> {
    const site = browser.keeping;
    const kept = this.keptCookies(browser);
    if (!browser.launched || !site || !kept || !this.core.options.signIns) {
      return Promise.resolve();
    }
    const read = new Promise<HostCookie[]>((resolve) => {
      const cancel = this.core.timer(KEEP_READ_MS, () => resolve([]));
      browser.current.page.cookies.all().then(
        (all) => {
          cancel();
          resolve(this.core.browsers.get(taskId) === browser ? cookiesOfSite(all, site) : []);
        },
        () => {
          cancel();
          resolve([]);
        },
      );
    });
    const run = (browser.carrying ?? Promise.resolve()).then(async () =>
      this.carryOut(browser, site, kept, await read),
    );
    browser.carrying = run;
    this.carries.add(browser);
    void run.then(() => {
      if (browser.carrying !== run) return;
      browser.carrying = undefined;
      this.carries.delete(browser);
    });
    return read.then(() => undefined);
  }

  /** One write of `keepLaunched`, which never throws: a failed one is tried again at the next page move or the Close. */
  private async carryOut(
    browser: Browser,
    site: string,
    kept: HostBrowserCookies,
    cookies: readonly HostCookie[],
  ): Promise<void> {
    const store = this.core.options.signIns;
    // Settings' Remove meanwhile ends the keep: nothing read before reaches
    // the kept profile or the list after, and Remove waits for this write
    // before it signs the profile out.
    if (!store || browser.keeping !== site) return;
    const others = store
      .records()
      .filter((record) => record.site !== site)
      .flatMap((record) => [record.site, ...(record.via ?? [])]);
    const own = cookies.filter((cookie) =>
      others.every((other) => cookiesOfSite([cookie], other).length === 0),
    );
    if (own.length === 0) return;
    try {
      await kept.set(own);
      if (browser.keeping !== site) return;
      const automatic = this.find(browser, site)?.automatic === true;
      const record = store.record(site, { automatic });
      browser.saved.set(record.site, record.id);
    } catch {
      // Tried again at the next page move or the Close.
    }
  }

  /**
   * Whether a browser the captain opened can use or keep a sign-in this
   * computer keeps: its view draws Use my sign-in and Keep my sign-in only
   * then, as the fact's `carries` says, and each refuses otherwise.
   */
  launchedCarries(browser: Browser): boolean {
    return (
      browser.launched === true &&
      this.core.options.signIns !== undefined &&
      this.keptCookies(browser) !== undefined
    );
  }

  /**
   * The kept profile a browser the captain opened carries its named sign-in
   * through: the built-in engine's alone. One an installed browser draws
   * offers no Use or Keep, since the bridge to that browser's kept profile
   * would lose a sign-in that lasts only the session and the partition a
   * cookie belongs to.
   */
  private keptCookies(browser: Browser): HostBrowserCookies | undefined {
    if ((browser.engine ?? "built-in") !== "built-in") return undefined;
    return this.core.options.host.kept?.cookies();
  }

  /** The captain's rule for a signed-in site, bound to the entry Settings showed. */
  allowAutomatic(site: string, id: string, automatic: boolean): TaskBrowserCommandResult {
    return this.core.options.signIns?.allowAutomatic(site, id, automatic)
      ? { ok: true }
      : { ok: false, text: "That signed-in site changed. Open Website sign-ins again." };
  }

  /**
   * The captain took a browser whose crewmate asked for a sign-in: its
   * page reopens in the kept profile, at the same address, so what the
   * captain signs in to stays (docs/task-browser.md, "Signed-in sites").
   */
  async openForSignIn(taskId: string, browser: Browser): Promise<void> {
    const url = addressOf(browser, browser.current);
    if (!isWebAddress(url) || browser.captains || !this.core.options.signIns) return;
    if (!(await this.move(taskId, browser, true, url))) {
      this.core.options.note?.(
        taskId,
        "its browser could not open the kept profile, so this sign-in will not stay for later tasks",
      );
    }
  }

  /**
   * The captain's Return control from the kept profile: the site signed in
   * to stays on the list, with the captain's rule, and this browser may use it.
   * A site whose cookies and page storage hold nothing keeps no entry.
   */
  async keep(browser: Browser, shownSite: string, automatic: boolean): Promise<string | undefined> {
    const store = this.core.options.signIns;
    if (!store) return "Control returned, but this computer keeps no sign-ins.";
    const pageSite = signInSite(siteOf(addressOf(browser, browser.current)));
    const shown = signInSite(shownSite);
    if (!namesPage(shown, pageSite))
      return "Control returned, but the page changed sites. Its sign-in was not added to the list.";
    try {
      const page = browser.current.page;
      const cookies = cookiesOfSite(await page.cookies.all(), pageSite);
      const storage = await page.storage.read().catch(() => undefined);
      if (cookies.length === 0 && (storage?.items.length ?? 0) === 0) {
        return "Control returned. This site holds no sign-in, so nothing was added for later tasks.";
      }
      // Kept for the whole site its cookies cover, but never wider than the
      // name the captain's question showed: a session cookie set after the
      // question last read them keeps the page's own name, as he agreed to.
      // The page's own name stays among the pages passed through, so Remove
      // clears its page storage too.
      const wide = signedInSiteOf(pageSite, cookies);
      const site = wide === shown ? wide : pageSite;
      const via = [...(browser.passed ?? []), pageSite].filter((one) => signInSite(one) !== site);
      const record = store.record(site, { automatic, via });
      browser.saved.set(record.site, record.id);
      return undefined;
    } catch {
      return "Control returned, but the sign-in could not be added to the list. It was not retried.";
    }
  }

  /**
   * The captain's click on a request card's signed-in site: the browser the
   * card names opens its page in the kept profile, signed in, and goes back
   * to its crewmate, woken once to take a fresh look. It grants the task
   * that site, never authority to spend. Refused in words unless that
   * browser still waits for the captain on a site the computer keeps.
   */
  async grant(taskId: string, handle: TaskBrowserHandle): Promise<TaskBrowserCommandResult> {
    const browser = this.core.browsers.get(taskId);
    if (!browser || !this.core.isHandled(browser, handle)) {
      return {
        ok: false,
        text: "This browser is no longer running, so it cannot use your sign-in.",
      };
    }
    return this.core.serial(taskId, async () => {
      if (this.core.browsers.get(taskId) !== browser || browser.control !== "waiting") {
        return { ok: false, text: "This browser is no longer waiting for your sign-in." };
      }
      const address = addressOf(browser, browser.current);
      const site = siteOf(address);
      const record = this.find(browser, site);
      if (!record) return { ok: false, text: `No sign-in for ${site} is kept on ${HERE.this}.` };
      const request = browser.request;
      const after = request?.after;
      browser.saved.set(record.site, record.id);
      browser.passed = new Set([...(browser.passed ?? []), ...(record.via ?? [])]);
      browser.control = "crewmate";
      browser.request = undefined;
      // The site reads its sign-in on the next load: in the kept profile, or
      // a reload there, unless the page answers a form a reload would resend.
      const outcome = browser.kept
        ? await loadOwn(browser.current, browser.current.page.reload()).catch(() => undefined)
        : await this.move(taskId, browser, true, address);
      if (this.core.browsers.get(taskId) !== browser) {
        return { ok: false, text: "This browser stopped before it could use your sign-in." };
      }
      if (!outcome && !browser.kept) {
        browser.saved.delete(record.site);
        browser.control = "waiting";
        browser.request = request;
        return { ok: false, text: `${HERE.This} could not open its kept profile right now.` };
      }
      const resent = outcome?.ok === false && outcome.code === FORM_RESEND;
      this.core.handBack(taskId, browser, {
        // i18n-exempt: the notice is served to the crewmate's model, never shown to a person
        notice: resent
          ? `The captain let this task use the sign-in kept for ${record.site} on ${HERE.this}${pageAt(record.site, site, " for its page at ")}. The page answers a form that was sent, so it was not reloaded and may not show the sign-in yet: open the site's address with ${browserCommand("open <url>")} to see it signed in. Refs from before are gone.`
          : `The captain let this task use the sign-in kept for ${record.site} on ${HERE.this}, and the page${pageAt(record.site, site, " at ")} opened with it: this is a fresh look at the page as it is now, and refs from before are gone. ${SAVED_SIGN_IN_FAILED_WORDS}`,
        note: `you let it use your sign-in at ${record.site}${pageAt(record.site, site, " on its page at ")}`,
        returned: {
          site,
          ...(record.site === signInSite(site) ? {} : { kept: record.site }),
          ...(after ? { after } : {}),
          saved: true,
          once: `browser-saved-sign-in:${this.core.session}:${browser.generation}:${signInSite(site)}`,
        },
      });
      return { ok: true };
    });
  }

  /** Recompute `passed` from the entries still in `browser.saved`. */
  private recomputePassed(browser: Browser): void {
    const via = this.viaOf(browser);
    browser.passed = via.length > 0 ? new Set(via) : undefined;
  }

  /**
   * Return control from the kept profile, once its crewmate holds the
   * browser again (docs/task-browser.md, "What a task may open there"): the
   * pages it may open there beside its entries become the sign-in pages those
   * entries name, so a sign-in that kept nothing leaves none of the pages the
   * captain passed through. Its open pages stay where they are, never
   * reloaded, since the page it was left on may be a sign-in's one-time
   * return address. A browser Remove reached while the captain held it is
   * reconciled as Remove would have done.
   */
  reconcileReturned(taskId: string, browser: Browser): Promise<string | undefined> {
    // Run once the crewmate holds it, so no navigation of the captain's time adds a page after.
    this.recomputePassed(browser);
    if (!this.pendingReturn.delete(browser)) return Promise.resolve(undefined);
    return this.reconcileKept(taskId, browser);
  }

  /**
   * Ensure a kept-profile browser holds only pages its remaining grants allow
   * (docs/task-browser.md, "Signed-in sites"): recompute `passed` from the
   * entries left, leave a browser the captain holds until Return control, and
   * reopen out of the kept profile unless remaining grants allow the current
   * page (or reopen in the kept profile if only another open page was
   * disallowed, closing that page).
   */
  async reconcileKept(taskId: string, browser: Browser): Promise<string | undefined> {
    if (this.core.browsers.get(taskId) !== browser) return undefined;
    if (browser.control === "captain" || browser.control === "taking") return undefined;
    this.recomputePassed(browser);
    if (!browser.kept) return undefined;
    const currentUrl = addressOf(browser, browser.current);
    const keepCurrent = browser.saved.size > 0 && this.allows(browser, currentUrl);
    const allAllowed =
      keepCurrent &&
      browser.pages.every((entry) => this.allows(browser, addressOf(browser, entry)));
    if (allAllowed) return undefined;
    const before = browser.notices.pageNotes.length;
    await this.move(taskId, browser, keepCurrent, currentUrl);
    return browser.notices.pageNotes.slice(before).at(-1);
  }

  /**
   * Before Remove or Remove all signs the kept profile out: each browser the
   * captain opened that held a removed sign-in ends, its private context
   * with it, so nothing of that sign-in stays usable there, and every write
   * still carrying a sign-in out lands first.
   */
  private async settle(ending: readonly string[]): Promise<void> {
    await Promise.all(ending.map((taskId) => this.core.endLaunched(taskId)));
    await Promise.all([...this.carries].map((browser) => browser.carrying));
  }

  /**
   * The captain's Remove in Settings: the site's entry goes from this
   * computer, every browser that used it loses the grant and the sign-in pages
   * it passed through for it and reopens its open page out of the kept profile
   * unless its remaining grants allow the address (a browser the captain holds
   * waits for Return control), a browser the captain opened that used or
   * keeps it ends, and the kept profile signs out of it - its cookies, and
   * its own origins' page storage, with those of the sign-in pages it passed
   * through and the names under it task browsers opened, where no other
   * entry names them; each affected crewmate is told on its next command.
   * A kept profile that cannot sign out puts the entry back on the list,
   * asking first and under a new id, for Remove to try again, unless a
   * Remove all started meanwhile.
   */
  async remove(site: string): Promise<TaskBrowserCommandResult> {
    const key = signInSite(site);
    const store = this.core.options.signIns;
    const emptied = this.emptied;
    const removed = store?.remove(key);
    // By id too: a browser may hold an entry by a narrower name it had before it folded into this one.
    // Also any browser whose passed-through pages name the site.
    const using = [...this.core.browsers].filter(
      ([, browser]) =>
        [...browser.saved.keys()].some((saved) => sameSignInSite(saved, key)) ||
        (removed !== undefined && [...browser.saved.values()].includes(removed.id)) ||
        [...(browser.passed ?? [])].some((passed) => sameSignInSite(passed, key)) ||
        (browser.keeping !== undefined && sameSignInSite(browser.keeping, key)),
    );
    if (!removed && using.length === 0) {
      return { ok: false, text: `${HERE.This} keeps no sign-in for ${key}.` };
    }
    // Nothing carries the site out again, not even a browser that already ended.
    for (const browser of [...this.carries, ...using.map(([, one]) => one)]) {
      if (browser.keeping && sameSignInSite(browser.keeping, key)) browser.keeping = undefined;
    }
    // Every grant goes before anything waits, so no open while browsers move or the kept
    // profile signs out - and none after a failed try - finds its way back in.
    for (const [, browser] of using) {
      for (const [savedSite, id] of browser.saved) {
        if (sameSignInSite(savedSite, key) || id === removed?.id) browser.saved.delete(savedSite);
      }
      if (browser.automaticTried) {
        for (const tried of browser.automaticTried) {
          if (sameSignInSite(tried, key)) browser.automaticTried.delete(tried);
        }
        if (browser.automaticTried.size === 0) browser.automaticTried = undefined;
      }
      if (browser.launched) continue;
      if (browser.control === "captain" || browser.control === "taking") {
        this.pendingReturn.add(browser);
        if (browser.passed) {
          for (const passed of browser.passed) {
            if (sameSignInSite(passed, key)) browser.passed.delete(passed);
          }
          if (browser.passed.size === 0) browser.passed = undefined;
        }
      } else {
        this.recomputePassed(browser);
      }
    }
    const others = new Set(
      (store?.records() ?? []).flatMap((record) => [
        record.site,
        ...(record.via ?? []),
        ...(record.opened ?? []),
      ]),
    );
    const sites = [
      key,
      ...[...(removed?.via ?? []), ...(removed?.opened ?? [])].filter((one) => !others.has(one)),
    ];
    // Affected kept browsers leave the kept profile before the profile clears the site.
    await Promise.all(
      using
        .filter(([, browser]) => !browser.launched)
        .map(([taskId, browser]) =>
          this.core.serial(taskId, () => this.reconcileKept(taskId, browser)),
        ),
    );
    await this.settle(using.filter(([, browser]) => browser.launched).map(([taskId]) => taskId));
    let failed = false;
    try {
      await this.core.options.host.kept?.forget(
        (cookies) => sites.flatMap((one) => cookiesOfSite(cookies, one)),
        sites.flatMap(siteOrigins),
      );
    } catch {
      failed = true;
      // Settings removes it again from its row; no grant a browser held comes back.
      if (removed && this.emptied === emptied) store?.putBack(removed);
    }
    for (const [taskId, browser] of using) {
      if (this.core.browsers.get(taskId) !== browser) continue;
      if (browser.launched) {
        this.core.options.onChange?.(taskId);
        continue;
      }
      const notices = browser.notices;
      notices.notice = `${notices.notice ? `${notices.notice} ` : ""}The captain removed the sign-in kept for ${key} from ${HERE.this}, so this browser is no longer signed in there. Ask on a card if the task still needs that site.`;
      this.core.options.note?.(
        taskId,
        `your sign-in at ${key} was removed, and its browser signed out of it`,
      );
      this.core.options.onChange?.(taskId);
    }
    if (!failed) return { ok: true };
    return {
      ok: false,
      text:
        removed && this.emptied === emptied
          ? `${HERE.This} could not sign the kept profile out of ${key}, so it stays on the list, and tasks ask you before they use it. Remove it again.`
          : `${HERE.This} could not sign the kept profile out of ${key}. Remove it again.`,
    };
  }

  /**
   * The captain's Remove all in Settings: every entry goes from this
   * computer, every browser in the kept profile reopens its page out of it,
   * signed out, every browser the captain opened that used or keeps a
   * sign-in ends, and the kept profile signs out of every site - those on the
   * list and any it holds that never reached it. Each crewmate whose browser
   * could use a sign-in is told on its next command.
   */
  async removeAll(): Promise<TaskBrowserCommandResult> {
    const store = this.core.options.signIns;
    this.emptied += 1;
    for (const record of store?.records() ?? []) store?.remove(record.site);
    // Every grant goes before anything waits, so no open while the kept
    // profile empties - and none after a failed try - finds its way back in.
    const touched = [...this.core.browsers].filter(
      ([, browser]) => browser.kept || browser.saved.size > 0 || browser.keeping !== undefined,
    );
    for (const browser of this.carries) browser.keeping = undefined;
    for (const [, browser] of this.core.browsers) {
      browser.saved.clear();
      browser.passed = undefined;
      browser.automaticTried = undefined;
      browser.keeping = undefined;
    }
    // The kept profile empties only once no browser draws from it.
    await Promise.all(
      touched
        .filter(([, browser]) => !browser.launched)
        .map(([taskId, browser]) =>
          this.core.serial(taskId, async () => {
            if (this.core.browsers.get(taskId) !== browser || !browser.kept) return;
            await this.move(taskId, browser, false, addressOf(browser, browser.current));
          }),
        ),
    );
    await this.settle(touched.filter(([, browser]) => browser.launched).map(([taskId]) => taskId));
    let failed = false;
    try {
      await this.core.options.host.kept?.forgetAll();
    } catch {
      failed = true;
    }
    for (const [taskId, browser] of touched) {
      if (this.core.browsers.get(taskId) !== browser) continue;
      if (browser.launched) {
        this.core.options.onChange?.(taskId);
        continue;
      }
      const notices = browser.notices;
      notices.notice = `${notices.notice ? `${notices.notice} ` : ""}The captain removed every sign-in kept on ${HERE.this}, so this browser is no longer signed in anywhere. Ask on a card if the task still needs a site signed in.`;
      this.core.options.note?.(
        taskId,
        "your sign-ins were removed, and its browser signed out of them",
      );
      this.core.options.onChange?.(taskId);
    }
    return failed
      ? {
          ok: false,
          text: `${HERE.This} removed every site from the list, but could not sign the kept profile out of them all. Remove all again.`,
        }
      : { ok: true };
  }

  /**
   * The crewmate's browser leaves the kept profile for a site it may not
   * use there: the site opens in an empty context of its own, signed out,
   * and its next answer says so.
   */
  private async leaveKept(taskId: string, browser: Browser, url: string): Promise<void> {
    if (this.core.browsers.get(taskId) !== browser || !browser.kept) return;
    if (this.allows(browser, url)) return;
    await this.move(taskId, browser, false, url);
  }

  /**
   * The browser's pages reopen at `url` in the kept profile or out of it,
   * and its crewmate's next answer says which. The load's outcome, or
   * nothing when they could not.
   */
  private async move(
    taskId: string,
    browser: Browser,
    kept: boolean,
    url: string,
  ): Promise<HostLoadOutcome | undefined> {
    const outcome = await this.core.moveProfile(taskId, browser, kept, url);
    if (!outcome || this.core.browsers.get(taskId) !== browser) return undefined;
    const site = siteOf(url);
    browser.notices.keep(
      "pageNotes",
      kept
        ? `This browser opened ${site} in the kept profile, where the captain's sign-in for it stays; refs from before are gone.`
        : `This task may not use the captain's sign-ins at ${site}, so the browser opened it in an empty context of its own, signed out; refs from before are gone.`,
    );
    return outcome;
  }
}
