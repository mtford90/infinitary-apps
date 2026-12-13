import type { HostLoadOutcome, HostPageEvents } from "@core/host";
import { expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { relayKey, startPageRelay } from "../livePages/pageRelay";
import { AskGrants } from "./pageProtocol";
import { connectWindowHostedPage, type WindowPageLease } from "./windowHostedPage";

it("keeps one INFI-68 window page generation and never accepts a navigation answer after its relay closes", async () => {
  const commands: string[] = [];
  const relay = await startPageRelay({
    key: relayKey(),
    page: "trip-search",
    target: {
      send: async (method) => {
        commands.push(method);
        return {};
      },
      listen: () => () => undefined,
    },
  });
  const url = "https://example.com/train/search";
  const load = deferred<HostLoadOutcome>();
  const gone = deferred<void>();
  const notices: string[] = [];
  let hear:
    | ((generation: string, notice: import("@shared/livePageProgram").LivePageNotice) => void)
    | undefined;
  let closed: string | undefined;
  const no = () => undefined;
  const events: HostPageEvents = {
    onNavigated: (next) => notices.push(next),
    onLoadFailed: no,
    onDialog: no,
    onFileChooser: no,
    onPicker: no,
    onPopup: no,
    onPageError: no,
    onConsole: no,
    onNetwork: no,
    onGone: () => gone.resolve(),
    onClosed: no,
    onAsk: async () => false,
  };
  const lease: WindowPageLease = {
    generation: "trip-search:3",
    endpoint: relay.endpoint,
    initial: { url: "about:blank", title: "" },
    alive: (generation) => !closed && generation === "trip-search:3",
    listen: (callback) => {
      hear = callback;
      return () => {
        hear = undefined;
      };
    },
    load: vi.fn(() => load.promise),
    history: async () => ({ ok: false, code: "no-history" }),
    reload: async () => ({ ok: true }),
    settle: async () => undefined,
    resize: async () => undefined,
    clearLocalStorage: async () => undefined,
    cookies: () => ({
      all: async () => [],
      set: async () => undefined,
      remove: async () => undefined,
    }),
    close: (generation) => {
      closed = generation;
    },
  };
  try {
    const page = await connectWindowHostedPage(
      lease,
      { width: 1000, height: 700 },
      events,
      { allow: () => true, onRefused: no },
      { readText: () => "", keep: no, clear: no, empty: () => true },
      new AskGrants(),
    );
    expect(commands).toContain("Page.setInterceptFileChooserDialog");
    expect(commands).toContain("Runtime.addBinding");
    hear?.("trip-search:2", {
      kind: "navigated",
      url: "https://example.com/old",
      title: "Old",
      newDocument: true,
    });
    expect(page.url()).toBe("about:blank");
    expect(notices).toEqual([]);
    hear?.("trip-search:3", { kind: "navigated", url, title: "Trip search", newDocument: true });
    expect(page.url()).toBe(url);
    expect(notices).toEqual([url]);
    const result = expect(page.load(url)).rejects.toThrow("Window-hosted page ended");
    expect(lease.load).toHaveBeenCalledWith("trip-search:3", url);
    await relay.close();
    await gone.promise;
    await result;
    load.resolve({ ok: true });
    expect(page.url()).toBe("");
    expect(closed).toBe("trip-search:3");
    expect(hear).toBeUndefined();
  } finally {
    await relay.close();
  }
});
