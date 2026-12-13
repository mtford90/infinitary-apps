import type { HostLoadOutcome, HostPageEvents, HostWindowPageProgram } from "@core/host";
import { expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { relayKey, startPageRelay } from "../livePages/pageRelay";
import { openWindowHostedPage } from "./windowHostedPage";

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
  let hear: Parameters<HostWindowPageProgram["open"]>[2] | undefined;
  let generation: string | undefined;
  const lifetime = new AbortController();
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
  const peer: HostWindowPageProgram = {
    signal: lifetime.signal,
    open: async (order, _decide, notice) => {
      generation = order.generation;
      hear = notice;
      return relay.endpoint;
    },
    effect: vi.fn(async (_browser, _generation, effect) => {
      if (effect.kind !== "load") throw new Error(`Unexpected effect ${effect.kind}`);
      return load.promise;
    }),
    close: (_browser, from) => {
      closed = from;
    },
  };
  try {
    const page = await openWindowHostedPage(
      {
        ...events,
        viewport: { width: 1000, height: 700 },
        proxy: { host: "127.0.0.1", port: 49152, username: "fixture", password: "fixture" },
        allow: () => true,
        onRefused: no,
        onDownload: no,
      },
      peer,
    );
    if (!page || !generation || !hear) throw new Error("The compatible window did not open a page");
    expect(commands).toContain("Page.setInterceptFileChooserDialog");
    expect(commands).toContain("Runtime.addBinding");
    expect(page.url()).toBe("about:blank");
    expect(notices).toEqual([]);
    hear({ kind: "navigated", url, title: "Trip search", newDocument: true });
    expect(page.url()).toBe(url);
    expect(notices).toEqual([url]);
    const result = expect(page.load(url)).rejects.toThrow("Window-hosted page ended");
    expect(peer.effect).toHaveBeenCalledWith(expect.any(String), generation, { kind: "load", url });
    await relay.close();
    await gone.promise;
    load.resolve({ ok: true });
    await result;
    expect(page.url()).toBe("");
    expect(closed).toBe(generation);
  } finally {
    await relay.close();
  }
});
