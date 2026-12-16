import type { HostLoadOutcome, HostPageEvents, HostWindowPageProgram } from "@core/host";
import { expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { relayKey, startPageRelay } from "../livePages/pageRelay";
import { openWindowHostedPage } from "./windowHostedPage";

const no = () => undefined;
const pageEvents: HostPageEvents = {
  onNavigated: no,
  onLoadFailed: no,
  onDialog: no,
  onFileChooser: no,
  onPicker: no,
  onPopup: no,
  onPageError: no,
  onConsole: no,
  onNetwork: no,
  onGone: no,
  onClosed: no,
  onAsk: async () => false,
};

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
  const events: HostPageEvents = {
    ...pageEvents,
    onNavigated: (next) => notices.push(next),
    onGone: () => gone.resolve(),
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

it("preserves INFI-68 drag cleanup and leaves navigation watch replacement to the background", async () => {
  const commands: string[] = [];
  const initialStream = deferred<void>();
  const retriedStream = deferred<void>();
  let streams = 0;
  const relay = await startPageRelay({
    key: relayKey(),
    page: "trip-search",
    target: {
      send: async (method) => {
        commands.push(method);
        if (method === "Page.startScreencast") {
          streams++;
          if (streams === 1) initialStream.resolve();
          else retriedStream.resolve();
        }
        return {};
      },
      listen: () => () => undefined,
    },
  });
  let hear: Parameters<HostWindowPageProgram["open"]>[2] | undefined;
  const onNavigated = vi.fn<HostPageEvents["onNavigated"]>();
  try {
    const page = await openWindowHostedPage(
      {
        ...pageEvents,
        onNavigated,
        viewport: { width: 1000, height: 700 },
        proxy: { host: "127.0.0.1", port: 49152, username: "fixture", password: "fixture" },
        allow: () => true,
        onRefused: no,
        onDownload: no,
      },
      {
        signal: new AbortController().signal,
        open: async (_order, _decide, notice) => {
          hear = notice;
          return relay.endpoint;
        },
        effect: async () => ({ ok: true }),
        close: no,
      },
    );
    if (!page || !hear) throw new Error("The compatible window did not open a page");
    const anchor = "https://example.com/train/search#results";
    const next = "https://example.com/train/timetable";
    page.watch(no);
    await initialStream.promise;
    const start = commands.length;
    await page.input({
      kind: "pointer",
      type: "down",
      x: 100,
      y: 120,
      button: "left",
      clickCount: 1,
      modifiers: 0,
    });
    hear({ kind: "navigated", url: anchor, title: "Trip search", newDocument: false });
    await page.cancelPointer?.();
    hear({ kind: "navigated", url: next, title: "Timetable", newDocument: true });
    // The clipboard-free move acknowledgement also drains earlier relay commands.
    await page.input({
      kind: "pointer",
      type: "move",
      x: 101,
      y: 120,
      button: "none",
      clickCount: 0,
      modifiers: 0,
    });
    expect.soft(onNavigated.mock.calls).toEqual([
      [anchor, true],
      [next, false],
    ]);
    expect
      .soft(commands.slice(start).filter((method) => method.startsWith("Input.")))
      .toEqual([
        "Input.dispatchMouseEvent",
        "Input.cancelDragging",
        "Input.dispatchMouseEvent",
        "Input.dispatchMouseEvent",
      ]);
    expect
      .soft(commands.slice(start).filter((method) => method.includes("Screencast")))
      .toEqual([]);
    hear({ kind: "load-finished" });
    await retriedStream.promise;
    expect(commands.slice(start).filter((method) => method.includes("Screencast"))).toEqual([
      "Page.stopScreencast",
      "Page.startScreencast",
    ]);
  } finally {
    await relay.close();
  }
});

it("admits the protected INFI-68 popup while Chromium holds observation and focus acknowledgements", async () => {
  const commands: string[] = [];
  const navigation = deferred<void>();
  const prepared = deferred<string>();
  const opened = deferred<void>();
  const ownerEvents: string[] = [];
  const createRelay = (
    page: string,
    send: Parameters<typeof startPageRelay>[0]["target"]["send"],
  ) => startPageRelay({ key: relayKey(), page, target: { send, listen: () => () => undefined } });
  const root = await createRelay("statement", async () => ({}));
  const guest = await createRelay("statement-preview", async (method) => {
    commands.push(method);
    if (method === "Network.enable" || method === "Emulation.setFocusEmulationEnabled") {
      await navigation.promise;
    }
    return {};
  });
  const viewport = { width: 1000, height: 700 };
  let offer: Parameters<HostWindowPageProgram["open"]>[3] | undefined;
  const peer: HostWindowPageProgram = {
    signal: new AbortController().signal,
    open: async (_order, _decide, _notice, popup) => {
      offer = popup;
      return root.endpoint;
    },
    effect: async (_browser, generation, effect) => {
      if (effect.kind !== "prepared") throw new Error(`Unexpected effect ${effect.kind}`);
      prepared.resolve(generation);
      return { ok: true };
    },
    close: no,
  };
  try {
    const page = await openWindowHostedPage(
      {
        ...pageEvents,
        viewport,
        proxy: { host: "127.0.0.1", port: 49152, username: "fixture", password: "fixture" },
        allow: () => true,
        onRefused: no,
        onDownload: no,
        onPopup: () => ({
          events: {
            ...pageEvents,
            onNavigated: (url) => ownerEvents.push(`navigated ${url}`),
            onLoadFailed: (url) => ownerEvents.push(`failed ${url}`),
          },
          viewport,
          opened: () => {
            ownerEvents.push("adopted");
            opened.resolve();
          },
        }),
      },
      peer,
    );
    if (!page || !offer) throw new Error("The compatible window did not open a page");
    const popup = offer("statement-preview", "https://example.com/statement");
    if (!popup) throw new Error("The statement popup was not reserved");
    popup.offered(guest.endpoint);
    await expect(prepared.promise).resolves.toBe("statement-preview");
    expect(commands.indexOf("Page.enable")).toBe(0);
    expect(commands.indexOf("Runtime.enable")).toBe(1);
    expect(commands).toEqual(
      expect.arrayContaining([
        "Page.setInterceptFileChooserDialog",
        "Runtime.addBinding",
        "Page.addScriptToEvaluateOnNewDocument",
        "Target.setAutoAttach",
      ]),
    );
    const statement = "https://example.com/statement";
    const unavailable = "https://example.com/statement/archive";
    popup.notice({
      kind: "navigated",
      url: statement,
      title: "Monthly statement",
      newDocument: true,
    });
    popup.notice({ kind: "load-failed", url: unavailable });
    expect(ownerEvents).toEqual([]);
    navigation.resolve();
    await opened.promise;
    expect(commands).toEqual(
      expect.arrayContaining([
        "Network.enable",
        "Emulation.setFocusEmulationEnabled",
        "Emulation.setDeviceMetricsOverride",
      ]),
    );
    expect(ownerEvents).toEqual(["adopted", `navigated ${statement}`, `failed ${unavailable}`]);
  } finally {
    navigation.resolve();
    await Promise.all([guest.close(), root.close()]);
  }
});
