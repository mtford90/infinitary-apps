import { connect } from "node:net";
import type { LivePageProgramReply } from "@shared/livePageProgram";
import type { BrowserWindow, WebContents } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { sessionStandIn } from "../../../tests/helpers/electronSessionStandIn";
import { pageOrders } from "./pageOrders";
import type { PageRelay } from "./pageRelay";
import { type LivePageSpec, LivePages } from "./registry";

// Intent: INFI-68's plan has one window-program registry make, move and end every live page,
// tearing down its relay, views, subscriptions and its browser's session, and keeps a task's
// contents out of the app's own windows. The program's end and the background program it serves
// rely on that: a page that ends while it opens, or cannot be made, leaves nothing listening or
// kept; a page moved or closed lets go of the window it left; a page refuses an address off the
// web as a task page does and opens no window of its own; a page's id comes free only once it is
// heard gone, its relay closed; and one page failing to end stops neither the others nor the
// program's end, which waits for every open and end still under way.

const electron = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");
  class FakeDebugger extends EventEmitter {
    private attached = false;
    attach(): void {
      this.attached = true;
    }
    detach(): void {
      this.attached = false;
    }
    isAttached(): boolean {
      return this.attached;
    }
    async sendCommand(): Promise<unknown> {
      return {};
    }
  }
  class FakeContents extends EventEmitter {
    readonly debugger = new FakeDebugger();
    private destroyed = false;
    /** What was asked of it, in order: its window-open handler set, and each load. */
    readonly asked: string[] = [];
    opens: ((details: { url: string }) => unknown) | null = null;
    isDestroyed(): boolean {
      return this.destroyed;
    }
    setUserAgent(): void {}
    setWebRTCIPHandlingPolicy(): void {}
    setWindowOpenHandler(handler: (details: { url: string }) => unknown): void {
      this.asked.push("window-open-handler");
      this.opens = handler;
    }
    async loadURL(url: string): Promise<void> {
      this.asked.push(`load ${url}`);
    }
    close(): void {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit("destroyed");
    }
  }
  class FakeContentView {
    readonly children: unknown[] = [];
    addChildView(view: unknown): void {
      this.removeChildView(view);
      this.children.push(view);
    }
    removeChildView(view: unknown): void {
      const at = this.children.indexOf(view);
      if (at >= 0) this.children.splice(at, 1);
    }
  }
  const made = {
    windows: [] as FakeWindow[],
    views: [] as FakeView[],
    viewFails: null as Error | null,
    /** Windows whose destroy throws, as Electron's does on an object it already let go. */
    destroyFails: new Set<FakeWindow>(),
  };
  class FakeWindow extends EventEmitter {
    readonly contentView = new FakeContentView();
    private readonly contents = new FakeContents();
    private destroyed = false;
    constructor() {
      super();
      made.windows.push(this);
    }
    /** As Electron's: a destroyed window's contents can no longer be read. */
    get webContents(): FakeContents {
      if (this.destroyed) throw new TypeError("Object has been destroyed");
      return this.contents;
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    /** As Electron's: no "close" first, only "closed". */
    destroy(): void {
      if (made.destroyFails.has(this)) throw new Error("Object has been destroyed");
      if (this.destroyed) return;
      this.destroyed = true;
      this.contents.close();
      this.emit("closed");
    }
  }
  class FakeView {
    readonly webContents: FakeContents;
    private bounds = { x: 0, y: 0, width: 0, height: 0 };
    constructor({ webContents }: { webContents?: FakeContents } = {}) {
      if (made.viewFails) throw made.viewFails;
      this.webContents = webContents ?? new FakeContents();
      made.views.push(this);
    }
    setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
      this.bounds = bounds;
    }
    getBounds() {
      return this.bounds;
    }
    setBackgroundColor(): void {}
  }
  return { made, FakeWindow, FakeView, FakeContents };
});

vi.mock("electron", () => ({
  BrowserWindow: electron.FakeWindow,
  WebContentsView: electron.FakeView,
}));

vi.mock("../host/taskBrowserNetwork", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../host/taskBrowserNetwork")>()),
  installTaskBrowserGuard: async () => () => undefined,
}));

/** Every relay the registry started, and a step to take, and wait for, before the next one starts. */
const relays = vi.hoisted(() => ({
  started: [] as PageRelay[],
  /** Each started relay once it closed. */
  closed: new Set<PageRelay>(),
  whileStarting: null as (() => unknown) | null,
}));

vi.mock("./pageRelay", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pageRelay")>();
  return {
    ...actual,
    startPageRelay: async (options: Parameters<typeof actual.startPageRelay>[0]) => {
      const step = relays.whileStarting;
      relays.whileStarting = null;
      await step?.();
      const relay = await actual.startPageRelay(options);
      relays.started.push(relay);
      void relay.closed.then(() => relays.closed.add(relay));
      return relay;
    },
  };
});

const { made } = electron;
const bounds = { x: 40, y: 80, width: 1280, height: 800 };

function spec(page: string, browser = "browser-1"): LivePageSpec {
  return {
    browser,
    page,
    viewport: { width: 1280, height: 800 },
    allow: ({ url }) => new URL(url).hostname === "example.com",
  };
}

let registries: LivePages[] = [];

function livePages(standIn: Parameters<typeof sessionStandIn>[1] = {}) {
  const heard: string[] = [];
  const sessions = new Map<string, ReturnType<typeof sessionStandIn>>();
  const pages = new LivePages({
    eligible: () => true,
    ready: (page) => heard.push(`ready ${page}`),
    gone: (page, why) => heard.push(`gone ${page} ${why}`),
    onProblem: (text) => heard.push(`problem ${text}`),
    sessionEnded: (browser, partition, problems) =>
      heard.push(
        `session-ended ${browser} ${sessions.get(partition)?.steps.join(",")} ${problems.length}`,
      ),
    fromPartition: (partition) => {
      const made = sessionStandIn(partition, standIn);
      sessions.set(partition, made);
      return made.session;
    },
  });
  registries.push(pages);
  return { pages, heard, sessions };
}

it.each(["cookies-set", "cookies-remove"] as const)(
  "stops a %s batch at the last issued cookie before clearing a closed browser",
  async (kind) => {
    const issued = deferred<void>();
    const finished = deferred<void>();
    const cleared: string[] = [];
    const { pages } = livePages({ onStep: (step) => cleared.push(step) });
    await pages.open(spec("statement"));
    const contents = made.views[0]?.webContents;
    if (!contents) throw new Error("No page owns the statement session");
    const names: string[] = [];
    const change = async (name: string) => {
      names.push(name);
      issued.resolve();
      await finished.promise;
    };
    Object.assign(contents, {
      session: {
        cookies: {
          set: ({ name }: { name: string }) => change(name),
          remove: (_url: string, name: string) => change(name),
        },
      },
    });
    const cookie = {
      value: "April",
      domain: "example.com",
      hostOnly: true,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
    } as const;
    const mutation = pages.effect("statement", {
      kind,
      cookies: [
        { ...cookie, name: "statement-month" },
        { ...cookie, name: "statement-preview" },
      ],
    });
    await issued.promise;
    const closed = pages.close("statement");
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(cleared).toEqual([]);
    } finally {
      finished.resolve();
      await Promise.all([mutation, closed]);
    }
    expect(names).toEqual(["statement-month"]);
    expect(cleared).toContain("clearStorageData");
  },
);

const window = () =>
  new electron.FakeWindow() as unknown as BrowserWindow & InstanceType<typeof electron.FakeWindow>;

/** Whether something still answers at the relay's port. */
function answers(port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "ECONNREFUSED" ? resolve(false) : reject(error),
    );
  });
}

const cleared = "closeAllConnections,clearStorageData,clearCache,clearAuthCache";

afterEach(async () => {
  await Promise.all(registries.map((pages) => pages.dispose()));
  registries = [];
  made.windows.length = 0;
  made.views.length = 0;
  made.viewFails = null;
  made.destroyFails.clear();
  relays.started.length = 0;
  relays.closed.clear();
  relays.whileStarting = null;
});

it("leaves nothing listening or kept when its page is destroyed while its relay starts", async () => {
  const { pages, heard } = livePages();
  relays.whileStarting = () => made.views[0]?.webContents.close();
  await expect(pages.open(spec("page-1"))).rejects.toThrow(
    "live page page-1 ended while it opened",
  );
  expect(heard).toEqual([`session-ended browser-1 ${cleared} 0`, "gone page-1 destroyed"]);
  expect(pages.size()).toBe(0);
  expect(made.windows[0]?.isDestroyed()).toBe(true);
  const [relay] = relays.started;
  if (!relay) throw new Error("no relay started");
  expect(await answers(relay.port)).toBe(false);
});

it("ends what it made, and its browser's session, when a page cannot be made", async () => {
  const { pages, heard } = livePages();
  made.viewFails = new Error("Failed to create the page's view");
  await expect(pages.open(spec("page-1"))).rejects.toThrow("Failed to create the page's view");
  expect(made.windows).toHaveLength(1);
  expect(made.windows[0]?.isDestroyed()).toBe(true);
  expect(heard).toEqual([`session-ended browser-1 ${cleared} 0`]);
  expect(pages.size()).toBe(0);
  expect(relays.started).toEqual([]);
});

it("lets go of a window its page moved out of, and of one destroyed while it showed the page", async () => {
  const { pages } = livePages();
  await pages.open(spec("page-1"));
  const [owner] = made.windows;
  const [view] = made.views;
  const first = window();
  const second = window();
  const listening = (win: typeof first) =>
    win.listenerCount("close") +
    win.listenerCount("closed") +
    win.webContents.listenerCount("did-start-navigation") +
    win.webContents.listenerCount("render-process-gone");
  expect(pages.present("page-1", first, bounds)).toBe("presented");
  expect(listening(first)).toBeGreaterThan(0);
  expect(pages.present("page-1", second, bounds)).toBe("presented");
  expect(listening(first)).toBe(0);
  expect(second.contentView.children).toContain(view);
  // Destroyed with no "close" first, as a forced destroy does: its contents went with it, and
  // the window's own listeners go without reading them.
  second.destroy();
  expect(second.listenerCount("close") + second.listenerCount("closed")).toBe(0);
  expect(pages.shownIn("page-1")).toBeNull();
  expect(owner?.contentView.children).toContain(view);
});

it("refuses its page's navigation to an address off the web its browser refuses", async () => {
  const { pages } = livePages();
  await pages.open(spec("page-1"));
  const [view] = made.views;
  let prevented = false;
  view?.webContents.emit("will-navigate", {
    url: "file:///etc/hosts",
    isMainFrame: true,
    preventDefault: () => {
      prevented = true;
    },
  });
  expect(prevented).toBe(true);
});

it("ends every page with the program, clearing each browser's session, and opens none after", async () => {
  const { pages, heard } = livePages();
  await pages.open(spec("page-1", "browser-1"));
  await pages.open(spec("page-2", "browser-2"));
  await pages.dispose();
  expect(heard.filter((line) => !line.startsWith("ready")).sort()).toEqual([
    "gone page-1 program-ends",
    "gone page-2 program-ends",
    `session-ended browser-1 ${cleared} 0`,
    `session-ended browser-2 ${cleared} 0`,
  ]);
  for (const relay of relays.started) expect(await answers(relay.port)).toBe(false);
  await expect(pages.open(spec("page-3"))).rejects.toThrow(
    "live pages are closing with the program",
  );
});

it("ends with the program only once a page still opening has closed the relay it started late", async () => {
  const { pages, heard } = livePages();
  let disposing!: (disposed: Promise<void>) => void;
  const disposed = new Promise<Promise<void>>((resolve) => {
    disposing = resolve;
  });
  // The program ends while the page's relay starts: the relay comes after the page's end began.
  relays.whileStarting = () => {
    disposing(pages.dispose());
  };
  let openSettled = false;
  const opening = pages.open(spec("page-1")).finally(() => {
    openSettled = true;
  });
  opening.catch(() => undefined);

  await await disposed;

  expect(openSettled).toBe(true);
  await expect(opening).rejects.toThrow("live page page-1 ended while it opened");
  const [relay] = relays.started;
  if (!relay) throw new Error("no relay started");
  expect(await answers(relay.port)).toBe(false);
  expect(heard).toEqual([`session-ended browser-1 ${cleared} 0`, "gone page-1 program-ends"]);
});

it("keeps an ended page's id taken, and the program's end waiting, until it has cleared its browser's session", async () => {
  let clearing!: () => void;
  let letClear!: () => void;
  const started = new Promise<void>((resolve) => {
    clearing = resolve;
  });
  const { pages, heard } = livePages({
    onStep: (step) => {
      if (step === "clearStorageData") clearing();
    },
    holds: {
      clearStorageData: new Promise<void>((resolve) => {
        letClear = resolve;
      }),
    },
  });
  // The held clear is let go however the test ends, or the registry's dispose after each test
  // waits on it and the tests after this one time out instead of this one failing.
  try {
    await pages.open(spec("page-1"));
    const closed = pages.close("page-1");
    await started;
    // Its id is still taken while its session clears, so no page under it is heard ready before
    // this one is heard gone.
    await expect(pages.open(spec("page-1"))).rejects.toThrow("live page page-1 is still ending");

    let disposed = false;
    const disposing = pages.dispose().then(() => {
      disposed = true;
    });
    // Every step the program's end takes on its own settles within this turn.
    await new Promise((resolve) => setImmediate(resolve));
    expect(disposed).toBe(false);

    letClear();
    await disposing;
    await closed;
    expect(heard).toEqual([
      "ready page-1",
      `session-ended browser-1 ${cleared} 0`,
      "gone page-1 closed",
    ]);
  } finally {
    letClear();
  }
});

it("denies every window its page asks to open, from before the page's first load", async () => {
  const { pages } = livePages();
  await pages.open(spec("page-1"));
  const contents = made.views[0]?.webContents;
  expect(contents?.asked).toEqual(["window-open-handler", "load about:blank"]);
  expect(contents?.opens?.({ url: "https://example.com/next" })).toEqual({ action: "deny" });
});

it("adopts Chromium's reserved guest without starting a replacement navigation", async () => {
  const { pages, heard } = livePages();
  const target = "https://example.com/form/answer";
  let adopted: Promise<{ endpoint: string }> | undefined;
  await pages.open({
    ...spec("opener"),
    background: {
      authority: { generation: "browser-1", decide: async () => false },
      electronAgent: "Mozilla/5.0 Chrome/148.0.0.0 Electron/43.8.13",
      proxy: { host: "127.0.0.1", port: 49152, username: "fixture", password: "fixture" },
      onRefused: () => undefined,
      reservePopup: (opener, url) =>
        opener === "opener" && url === target
          ? {
              page: "form-answer",
              viewport: bounds,
              adopted: (offer) => {
                adopted = offer;
              },
              failed: (error) => {
                throw error;
              },
            }
          : undefined,
    },
  });
  const reply = made.views[0]?.webContents.opens?.({ url: target }) as {
    action: string;
    createWindow: (options: { webContents: InstanceType<typeof electron.FakeContents> }) => unknown;
  };
  expect(reply.action).toBe("allow");
  const native = new electron.FakeContents();
  expect(reply.createWindow({ webContents: native })).toBe(native);
  expect(made.views[1]?.webContents).toBe(native);
  expect(native.asked).toEqual(["window-open-handler"]);
  expect(adopted).toBeDefined();
  await adopted;
  expect(heard).toEqual(["ready opener", "ready form-answer"]);
  await pages.close("form-answer");
  expect(native.isDestroyed()).toBe(true);
  expect(pages.ids()).toEqual(["opener"]);
});

it("holds the native popup's first document until the background prepares the original guest", async () => {
  const { pages, sessions } = livePages();
  const order = pageOrders(
    pages,
    () => "Mozilla/5.0 Chrome/148.0.0.0 Electron/43.8.13",
    () => true,
  );
  const connection = new AbortController();
  const parent = { browser: "statement-browser", generation: "statement-page" };
  const first = deferred<void>();
  const guestOffered = deferred<string>();
  const requests: string[] = [];
  const reply = async (message: LivePageProgramReply) => {
    if (message.kind === "opened") {
      if (message.generation === parent.generation) first.resolve();
      else guestOffered.resolve(message.generation);
    }
    if (message.kind === "request") requests.push(message.request.url);
    return true;
  };
  order(
    {
      ...parent,
      kind: "open",
      viewport: bounds,
      proxy: { host: "127.0.0.1", port: 49152, username: "fixture", password: "fixture" },
    },
    connection.signal,
    reply,
  );
  try {
    await first.promise;
    const address = "https://example.com/statement";
    const sender = made.views[0]?.webContents.opens?.({ url: address }) as {
      createWindow: (options: {
        webContents: InstanceType<typeof electron.FakeContents>;
      }) => unknown;
    };
    const native = new electron.FakeContents();
    sender.createWindow({ webContents: native });
    const session = [...sessions.values()][0];
    if (!session) throw new Error("No statement session");
    const firstRequest = session.request({
      url: address,
      method: "POST",
      resourceType: "mainFrame",
      webContents: native as unknown as WebContents,
    });
    const generation = await guestOffered.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(requests).toEqual([]);
    order(
      {
        ...parent,
        generation,
        kind: "effect",
        call: "prepared-guest",
        effect: { kind: "prepared" },
      },
      connection.signal,
      reply,
    );
    await expect(firstRequest).resolves.toBe(false);
    expect(requests).toEqual([address]);
  } finally {
    connection.abort();
  }
});

it("closes a page while its relay starts only once that relay closed, so its id comes free with nothing listening", async () => {
  const { pages, heard } = livePages();
  // The relay as it stood the moment the page's close settled.
  const atClose: Promise<string>[] = [];
  relays.whileStarting = () => {
    atClose.push(
      pages.close("page-1").then(() => {
        const [relay] = relays.started;
        if (!relay) return "not started";
        return relays.closed.has(relay) ? "closed" : "listening";
      }),
    );
  };

  await expect(pages.open(spec("page-1"))).rejects.toThrow(
    "live page page-1 ended while it opened",
  );

  expect(await atClose[0]).toBe("closed");
  expect(heard).toEqual([`session-ended browser-1 ${cleared} 0`, "gone page-1 closed"]);
});

it("ends every other page with the program, and the program's end settles, when one page cannot be wholly ended", async () => {
  const { pages, heard } = livePages();
  await pages.open(spec("page-1", "browser-1"));
  await pages.open(spec("page-2", "browser-2"));
  const [owner] = made.windows;
  if (!owner) throw new Error("no owner made");
  made.destroyFails.add(owner);

  await pages.dispose();

  expect(heard.filter((line) => !line.startsWith("ready")).sort()).toEqual([
    "gone page-1 program-ends",
    "gone page-2 program-ends",
    "problem [live pages] page page-1 was not wholly ended: owner: Object has been destroyed",
    `session-ended browser-1 ${cleared} 0`,
    `session-ended browser-2 ${cleared} 0`,
  ]);
  expect(pages.size()).toBe(0);
  for (const relay of relays.started) expect(await answers(relay.port)).toBe(false);
});
