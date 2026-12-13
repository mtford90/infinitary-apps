import { randomUUID } from "node:crypto";
import type {
  HostBrowserCookies,
  HostBrowserOpen,
  HostBrowserPage,
  HostBrowserViewport,
  HostLoadOutcome,
  HostPageEvents,
  HostWindowPageProgram,
} from "@core/host";
import type { LivePageEffect, LivePageNotice } from "@shared/livePageProgram";
import { systemClipboard } from "./pageClipboard";
import { AskGrants, type ProtocolPage, pageStorage } from "./pageProtocol";
import { connectPageRelay } from "./pageRelayClient";
import { protocolDriver } from "./protocolDriver";

/** One lease of a page, from the paired window program. A replacement never reuses the lease. */
type WindowPageLease = {
  generation: string;
  endpoint: string;
  initial: { url: string; title: string };
  alive(generation: string): boolean;
  listen(hear: (generation: string, notice: LivePageNotice) => void): () => void;
  load(generation: string, url: string): Promise<HostLoadOutcome>;
  history(generation: string, direction: "back" | "forward"): Promise<HostLoadOutcome>;
  reload(generation: string): Promise<HostLoadOutcome>;
  settle(generation: string): Promise<void>;
  resize(generation: string, viewport: HostBrowserViewport): Promise<void>;
  clearLocalStorage(generation: string, origin: string): Promise<void>;
  revokePermissions(generation: string): Promise<void>;
  cookies(generation: string): HostBrowserCookies;
  close(generation: string): void;
};

/**
 * Drives only a lease delivered by the window-program negotiation. TaskBrowsers still owns
 * every caller, page reference and watch; the relay carries the existing page commands only.
 */
async function connectWindowHostedPage(
  lease: WindowPageLease,
  viewport: HostBrowserViewport,
  events: HostPageEvents,
  browser: Pick<HostBrowserOpen, "allow" | "onRefused">,
  clipboard: ProtocolPage["clipboard"],
  grants: AskGrants,
  popup?: { admit: () => Promise<void>; opened: (page: HostBrowserPage) => void },
): Promise<HostBrowserPage> {
  const { generation } = lease;
  let ended = false;
  let ready = false;
  const pending = new Set<() => void>();
  const startupNotices: (() => void)[] = [];
  const relayLifetime = new AbortController();
  const endedError = (): Error => new Error("Window-hosted page ended");
  let { url, title } = lease.initial;
  let driver: ReturnType<typeof protocolDriver> | undefined;
  let relay: Awaited<ReturnType<typeof connectPageRelay>> | undefined;
  let unlisten: (() => void) | undefined;
  const current = (): boolean => !ended && lease.alive(generation);
  const alive = (): boolean => current() && relay?.alive() === true;
  const end = (): void => {
    if (ended) return;
    ended = true;
    for (const refuse of pending) refuse();
    pending.clear();
    startupNotices.length = 0;
    unlisten?.();
    driver?.end();
    relayLifetime.abort();
    lease.close(generation);
  };
  const gone = (why: string): void => {
    if (ended) return;
    end();
    if (ready) events.onGone(why);
  };
  const notifyOwner = (notice: () => void): void => {
    if (ready) notice();
    // TaskBrowsers ignores notices until it owns the guest. The first document
    // can commit while Chromium is still acknowledging network observation.
    else if (popup) startupNotices.push(notice);
  };
  unlisten = lease.listen((from, notice) => {
    if (from !== generation || ended) return;
    if (notice.kind === "closed") {
      end();
      if (ready) events.onClosed();
    } else if (notice.kind === "gone") gone(notice.reason);
    else if (current()) {
      switch (notice.kind) {
        case "navigated":
          url = notice.url;
          title = notice.title;
          notifyOwner(() => events.onNavigated(notice.url));
          if (notice.newDocument) driver?.watchAgain();
          break;
        case "title":
          title = notice.title;
          break;
        case "load-failed":
          url = notice.url;
          title = "";
          notifyOwner(() => events.onLoadFailed(notice.url));
          break;
        case "load-finished":
          driver?.watchAgain();
          break;
      }
    }
  });
  // The return trip is fenced too: a completed effect from an old page must not look like
  // a result from its successor. Lost outcomes are never retried here.
  const effect = <T>(run: () => Promise<T>): Promise<T> => {
    if (!alive()) return Promise.reject(endedError());
    return new Promise((resolve, reject) => {
      const refuse = () => reject(endedError());
      pending.add(refuse);
      const finish = (answer: () => void): void => {
        if (!pending.delete(refuse)) return;
        if (alive()) answer();
        else refuse();
      };
      try {
        void run().then(
          (result) => finish(() => resolve(result)),
          (error: unknown) => finish(() => reject(error)),
        );
      } catch (error) {
        finish(() => reject(error));
      }
    });
  };
  try {
    if (!current()) throw endedError();
    relay = await connectPageRelay(
      lease.endpoint,
      (method, params, session) => driver?.message(method, params, session),
      () => gone("window-host-disconnected"),
      relayLifetime.signal,
    );
    const attached = relay;
    if (!alive()) throw endedError();
    const shared: ProtocolPage = {
      ...browser,
      events,
      grants,
      clipboard,
      alive,
      url: () => (alive() ? url : ""),
      sendTo: <T>(method: string, params?: Record<string, unknown>, session?: string) =>
        effect(() => attached.sendTo<T>(method, params, session)),
    };
    const page = protocolDriver(shared, viewport);
    driver = page;
    await page.prepare(popup?.admit);
    if (!alive()) throw endedError();
    const cookies = lease.cookies(generation);
    const hosted: HostBrowserPage = {
      ...page.commands,
      cookies: {
        all: () => effect(cookies.all),
        set: (values) => effect(() => cookies.set(values)),
        remove: (values) => effect(() => cookies.remove(values)),
      },
      storage: pageStorage(page.send, true, (origin) =>
        effect(() => lease.clearLocalStorage(generation, origin)),
      ),
      session: pageStorage(page.send, false, async () => undefined),
      url: shared.url,
      title: () => (alive() ? title : ""),
      load: (address) => effect(() => lease.load(generation, address)),
      history: (direction) => effect(() => lease.history(generation, direction)),
      reload: () => effect(() => lease.reload(generation)),
      settle: () => effect(() => lease.settle(generation)),
      resize: (size) => page.resize(size, () => effect(() => lease.resize(generation, size))),
      watch: page.watch,
      revokeAsks: async () => {
        await grants.revoke();
        await effect(() => lease.revokePermissions(generation));
      },
      allowCopies: () => {
        if (alive()) grants.holdWrites();
      },
      close: end,
    };
    popup?.opened(hosted);
    ready = true;
    for (const notice of startupNotices) {
      if (!alive()) break;
      notice();
    }
    startupNotices.length = 0;
    return hosted;
  } catch (error) {
    end();
    throw error;
  }
}

type PeerPage = ReturnType<typeof peerPage>;

function peerPage(peer: HostWindowPageProgram, browser: string, generation: string) {
  const listeners = new Set<(generation: string, notice: LivePageNotice) => void>();
  let ended = false;
  const initial = { url: "about:blank", title: "" };
  const tell = (notice: LivePageNotice): void => {
    if (notice.kind === "navigated")
      Object.assign(initial, { url: notice.url, title: notice.title });
    else if (notice.kind === "title") initial.title = notice.title;
    else if (notice.kind === "load-failed") Object.assign(initial, { url: notice.url, title: "" });
    for (const hear of listeners) hear(generation, notice);
    if (notice.kind === "gone" || notice.kind === "closed") close();
  };
  const gone = (): void => tell({ kind: "gone", reason: "window-host-disconnected" });
  const close = (): void => {
    if (ended) return;
    ended = true;
    peer.signal.removeEventListener("abort", gone);
    listeners.clear();
    peer.close(browser, generation);
  };
  peer.signal.addEventListener("abort", gone, { once: true });
  const run = (effect: LivePageEffect) => peer.effect(browser, generation, effect);
  const checked = async (effect: LivePageEffect) => {
    const result = await run(effect);
    if (!result.ok) throw new Error(result.code);
    return result;
  };
  return {
    close,
    tell,
    checked,
    lease: (endpoint: string): WindowPageLease => ({
      generation,
      endpoint,
      initial,
      alive: (from) => from === generation && !ended && !peer.signal.aborted,
      listen: (hear) => {
        listeners.add(hear);
        return () => listeners.delete(hear);
      },
      load: (_from, url) => run({ kind: "load", url }),
      history: (_from, direction) => run({ kind: "history", direction }),
      reload: () => run({ kind: "reload" }),
      settle: async () => {
        await checked({ kind: "settle" });
      },
      resize: async (_from, viewport) => {
        await checked({ kind: "resize", viewport });
      },
      clearLocalStorage: async (_from, origin) => {
        await checked({ kind: "clear-storage", origin });
      },
      revokePermissions: async () => {
        await checked({ kind: "revoke-permissions" });
      },
      cookies: () => ({
        all: async () => (await checked({ kind: "cookies-all" })).cookies ?? [],
        set: async (cookies) => {
          await checked({ kind: "cookies-set", cookies: [...cookies] });
        },
        remove: async (cookies) => {
          await checked({ kind: "cookies-remove", cookies: [...cookies] });
        },
      }),
      close,
    }),
  };
}

/** The source-build trial reaches the same adapter a later rollout can select. */
export async function openWindowHostedPage(
  input: HostBrowserOpen,
  peer: HostWindowPageProgram,
): Promise<HostBrowserPage | undefined> {
  if (input.kept || input.proxy.host !== "127.0.0.1") return undefined;
  const browser = randomUUID();
  const generation = randomUUID();
  const root = peerPage(peer, browser, generation);
  const grants = new AskGrants(async (permission, origin, granted) => {
    await root.checked({ kind: "permission", permission, origin, granted });
  });
  const drive = (
    page: PeerPage,
    endpoint: string,
    size: HostBrowserViewport,
    events: HostPageEvents,
  ) => connectWindowHostedPage(page.lease(endpoint), size, events, input, systemClipboard, grants);
  try {
    const endpoint = await peer.open(
      {
        kind: "open",
        browser,
        generation,
        viewport: input.viewport,
        proxy: { ...input.proxy, host: "127.0.0.1" },
      },
      input.allow,
      root.tell,
      (childGeneration, url) => {
        const popup = input.onPopup(url);
        if (!popup) return;
        const child = peerPage(peer, browser, childGeneration);
        return {
          notice: child.tell,
          offered: (endpoint) => {
            void connectWindowHostedPage(
              child.lease(endpoint),
              popup.viewport,
              popup.events,
              input,
              systemClipboard,
              grants,
              {
                admit: async () => {
                  await child.checked({ kind: "prepared" });
                },
                opened: popup.opened,
              },
            ).catch(child.close);
          },
        };
      },
      (effect) => {
        if (effect.kind === "download-cancelled") {
          const { url, name, bytes } = effect;
          input.onDownloadCancelled?.({ url, name, bytes });
        } else if (effect.kind === "popup-refused") input.onPopup(effect.url, true);
        else input.onRefused(effect);
      },
    );
    return await drive(root, endpoint, input.viewport, input);
  } catch {
    // No task address has been loaded. The caller can still choose its hidden host.
    root.close();
    return undefined;
  }
}
