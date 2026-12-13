import type {
  HostBrowserCookies,
  HostBrowserOpen,
  HostBrowserPage,
  HostBrowserViewport,
  HostLoadOutcome,
  HostPageEvents,
} from "@core/host";
import type { ProtocolPage } from "./pageProtocol";
import { type AskGrants, pageStorage } from "./pageProtocol";
import { connectPageRelay } from "./pageRelayClient";
import { protocolDriver } from "./protocolDriver";

export type WindowPageNotice =
  | { kind: "navigated"; url: string; title: string; newDocument: boolean }
  | { kind: "title"; title: string }
  | { kind: "load-failed"; url: string }
  | { kind: "load-finished" }
  | { kind: "closed" }
  | { kind: "gone"; reason: string };

/** One lease of a page, from the paired window program. A replacement never reuses the lease. */
export type WindowPageLease = {
  generation: string;
  endpoint: string;
  initial: { url: string; title: string };
  alive(generation: string): boolean;
  listen(hear: (generation: string, notice: WindowPageNotice) => void): () => void;
  load(generation: string, url: string): Promise<HostLoadOutcome>;
  history(generation: string, direction: "back" | "forward"): Promise<HostLoadOutcome>;
  reload(generation: string): Promise<HostLoadOutcome>;
  settle(generation: string): Promise<void>;
  resize(generation: string, viewport: HostBrowserViewport): Promise<void>;
  clearLocalStorage(generation: string, origin: string): Promise<void>;
  cookies(generation: string): HostBrowserCookies;
  close(generation: string): void;
};

/**
 * Drives only a lease delivered by the window-program negotiation. TaskBrowsers still owns
 * every caller, page reference and watch; the relay carries the existing page commands only.
 */
export async function connectWindowHostedPage(
  lease: WindowPageLease,
  viewport: HostBrowserViewport,
  events: HostPageEvents,
  browser: Pick<HostBrowserOpen, "allow" | "onRefused">,
  clipboard: ProtocolPage["clipboard"],
  grants: AskGrants,
): Promise<HostBrowserPage> {
  const { generation } = lease;
  let ended = false;
  let ready = false;
  const pending = new Set<() => void>();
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
          if (ready) events.onNavigated(url);
          if (notice.newDocument) driver?.watchAgain();
          break;
        case "title":
          title = notice.title;
          break;
        case "load-failed":
          url = notice.url;
          title = "";
          if (ready) events.onLoadFailed(url);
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
      () => gone("window page relay disconnected"),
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
    await page.prepare();
    if (!alive()) throw endedError();
    const cookies = lease.cookies(generation);
    ready = true;
    return {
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
      revokeAsks: () => grants.revoke(),
      allowCopies: () => {
        if (alive()) grants.holdWrites();
      },
      close: end,
    };
  } catch (error) {
    end();
    throw error;
  }
}
