import { spawn } from "node:child_process";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import electronPath from "electron";
import { WebSocket } from "ws";
import { RESET_MARK_SUFFIX } from "../../src/core/reset/mark";
import { START_HERE_ARG } from "../../src/main/besideRun";
import type { LivePagesTrial } from "../../src/main/livePages/windowProgram";
import { RUN_UPDATED_EXIT } from "../../src/main/runCommand";
import { COMMAND_STOP_WORDS } from "../../src/renderer/src/settings/commandStopWords";
import { COMMAND_NOTICE_WORDS } from "../../src/shared/commandNotice";
import * as m from "../../src/shared/i18n/messages.generated";
import { UPDATE_WORDS } from "../../src/shared/updateWords";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { endCommands, run, runEnv } from "./commandRun";
import {
  builtAppDir,
  defaultClaudeStubDir,
  hermeticEnv,
  type LaunchedApp,
  launchApp,
  STAND_IN_KEY_SWITCHES,
} from "./launch";
import { writeMockClaudeClient } from "./mockClaudeClient";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { settingRow } from "./settings";
import { pressKey, pressKeyEndingApp } from "./windowKeys";

/**
 * The window opened beside a command keeps live task pages
 * (docs/task-browser.md, "A live page in the window"; INFI-68's plan for
 * the window's live pages). Nothing opens one yet but this journey, through
 * the source build's trial switch. Data: a loopback fixture site with one
 * page and a service worker; for the reset, disposable Secrets with a
 * stand-in system confirmation; for the update, a direct copy's update stood
 * in (`INFINITARY_MAC_UPDATE_STAND_IN`), which replaces nothing. Shared
 * resources: one command and its window on their own loopback port; each
 * relay client is this test's own socket.
 */

test.afterEach(endCommands);

/** Lets a source build's journey reach the window program's live pages (src/main/livePages/windowProgram.ts). */
const TRIAL_ENV = { INFINITARY_LIVE_PAGES_TRIAL: "1" };

/** A loopback site with one page and a text field, and a service worker, counting the requests it answered. */
async function fixtureSite() {
  let answered = 0;
  const server = createServer((request, response) => {
    answered++;
    if (request.url === "/worker.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(`self.addEventListener("fetch", () => {});`);
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><title>fixture</title><input id=typed><p>fixture</p>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    answered: () => answered,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The background program's side of a relay: page protocol commands over its one socket. */
class RelayClient {
  private next = 1;
  private readonly waiting = new Map<number, (frame: Record<string, unknown>) => void>();
  /** Resolves with the close code once the relay closed its socket. */
  readonly closed: Promise<number>;

  constructor(private readonly ws: WebSocket) {
    ws.on("message", (data) => {
      const frame = JSON.parse(String(data)) as Record<string, unknown>;
      if (typeof frame.id === "number") this.waiting.get(frame.id)?.(frame);
    });
    // A command the relay never answered settles when its socket closes, naming the close.
    this.closed = new Promise((resolve) =>
      ws.once("close", (code) => {
        for (const settle of this.waiting.values())
          settle({ error: { message: `closed ${code} before an answer` } });
        this.waiting.clear();
        resolve(code);
      }),
    );
  }

  async send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.next++;
    const frame = await new Promise<Record<string, unknown>>((resolve) => {
      this.waiting.set(id, resolve);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
    this.waiting.delete(id);
    if (frame.error) throw new Error((frame.error as { message: string }).message);
    return frame.result;
  }

  /**
   * A command the page never answers, sent after the relay forwarded it: the
   * quick command behind it is answered only once both reached the relay.
   */
  async pending(): Promise<{ answer: Promise<unknown> }> {
    const answer = this.send("Runtime.evaluate", {
      expression: "new Promise(() => {})",
      awaitPromise: true,
    });
    answer.catch(() => {});
    await this.evaluate("1");
    return { answer };
  }

  async evaluate(expression: string): Promise<unknown> {
    const answer = (await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })) as { result: { value?: unknown } };
    return answer.result.value;
  }

  async goTo(url: string): Promise<void> {
    await this.evaluate(`location.href = ${JSON.stringify(url)}; 1`);
    await expect
      .poll(() => this.evaluate("document.readyState === 'complete' && location.href"))
      .toBe(url);
  }

  close(): void {
    this.ws.close();
  }
}

/** Upgrades to `url`, answering the status a refusal gave. */
function dial(url: string, headers: Record<string, string> = {}): Promise<WebSocket | number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => resolve(ws));
    ws.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
    ws.once("error", reject);
  });
}

async function connectRelay(endpoint: string): Promise<RelayClient> {
  const ws = await dial(endpoint);
  if (typeof ws === "number") throw new Error(`relay refused ${ws}`);
  return new RelayClient(ws);
}

/** Opens a live page in the window program; its relay endpoint comes back to the test alone. */
function openLivePage(opened: LaunchedApp, browser: string, page: string, origin: string) {
  return opened.app.evaluate(
    async (_electron, spec) => {
      const trial = (globalThis as Record<symbol, unknown>)[
        Symbol.for("infinitary.livePages")
      ] as LivePagesTrial;
      const { endpoint } = await trial.pages.open({
        browser: spec.browser,
        page: spec.page,
        viewport: { width: 800, height: 600 },
        allow: ({ url }: { url: string }) =>
          url === "about:blank" || url.startsWith(`${spec.origin}/`),
      });
      return endpoint as string;
    },
    { browser, page, origin },
  );
}

function heard(opened: LaunchedApp): Promise<string[]> {
  return opened.app.evaluate(() =>
    (
      (globalThis as Record<symbol, unknown>)[Symbol.for("infinitary.livePages")] as LivePagesTrial
    ).heard.slice(),
  );
}

/** Where this journey keeps, in the window program, a window it shows while a quit is held. */
const SHOWN_WHILE_HELD = "infinitary.livePages.journeyShownWhileHeld";

/** Where this journey keeps, in the window program, the sessions of the pages it reads. */
const KEPT_SESSIONS = "infinitary.livePages.journeySessions";

/** Where the first journey keeps, in the window program, what a page's ask to open a window made. */
const OPENS_HEARD = "infinitary.livePages.journeyOpens";

/** The cookies each kept session holds, by browser. */
function cookiesKept(opened: LaunchedApp): Promise<Record<string, number>> {
  return opened.app.evaluate(async (_electron, slot) => {
    const kept = (globalThis as Record<symbol, unknown>)[Symbol.for(slot)] as Record<
      string,
      Electron.Session
    >;
    const counts: Record<string, number> = {};
    for (const [browser, ses] of Object.entries(kept))
      counts[browser] = (await ses.cookies.get({})).length;
    return counts;
  }, KEPT_SESSIONS);
}

function livePageIds(opened: LaunchedApp): Promise<string[]> {
  return opened.app.evaluate(() =>
    (
      (globalThis as Record<symbol, unknown>)[Symbol.for("infinitary.livePages")] as LivePagesTrial
    ).pages.ids(),
  );
}

/** The service workers running in a browser's kept session. */
function workersRunning(opened: LaunchedApp, browser: string): Promise<number> {
  return opened.app.evaluate(
    (_electron, input) => {
      const kept = (globalThis as Record<symbol, unknown>)[Symbol.for(input.slot)] as Record<
        string,
        Electron.Session
      >;
      return Object.keys(kept[input.browser]?.serviceWorkers.getAllRunning() ?? {}).length;
    },
    { slot: KEPT_SESSIONS, browser },
  );
}

/**
 * Says on the window program's output what it hears from here on, which the
 * journey still reads once the program is gone (`heardSaid`).
 */
function tapHeard(opened: LaunchedApp): Promise<void> {
  return opened.app.evaluate(() => {
    const { heard } = (globalThis as Record<symbol, unknown>)[
      Symbol.for("infinitary.livePages")
    ] as LivePagesTrial;
    const keep = heard.push.bind(heard);
    heard.push = (...lines: string[]) => {
      for (const line of lines) process.stdout.write(`live page heard: ${line}\n`);
      return keep(...lines);
    };
  });
}

function heardSaid(said: () => string): string[] {
  return said()
    .split("\n")
    .flatMap((line) => line.match(/live page heard: (.*)$/)?.slice(1) ?? []);
}

async function startBeside(
  dir: string,
  window: {
    env?: Record<string, string>;
    launch?: (options: {
      userDataDir: string;
      env: Record<string, string>;
    }) => Promise<LaunchedApp>;
  } = {},
) {
  const ran = run(await runEnv(dir));
  await ran.started();
  const opened = await (window.launch ?? launchApp)({
    userDataDir: dir,
    env: { ...TRIAL_ENV, ...window.env },
  });
  // What the window program says from here on, where a relay's key must never appear.
  let said = "";
  const hear = (chunk: unknown) => {
    said += String(chunk);
  };
  opened.app.process().stdout?.on("data", hear);
  opened.app.process().stderr?.on("data", hear);
  return {
    ran,
    opened,
    said: () => `${said}${ran.lines().join("\n")}${ran.notes().join("\n")}${ran.error()}`,
  };
}

/** Ends the window program, whose live pages would hold its quit: every page closes first. */
async function endWindowProgram(opened: LaunchedApp): Promise<void> {
  await opened.app
    .evaluate(() =>
      (
        (globalThis as Record<symbol, unknown>)[
          Symbol.for("infinitary.livePages")
        ] as LivePagesTrial
      ).pages.closeAll(),
    )
    .catch(() => {});
  await opened.close().catch(() => {});
}

/** The text files under `dir` that hold `needle`: logs and diagnostics, never a database. */
function filesHolding(dir: string, needle: string): string[] {
  const holding: string[] = [];
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    const path = join(dir, name);
    if (!/\.(log|txt|json|jsonl|ndjson)$/.test(name) || !statSync(path).isFile()) continue;
    if (readFileSync(path, "latin1").includes(needle)) holding.push(name);
  }
  return holding;
}

test("live pages in the window are sandboxed, kept apart by browser, and reached only through their own relay", async () => {
  test.setTimeout(240_000);
  const site = await fixtureSite();
  const dir = scratchDir("infinitary-live-pages-");
  const { ran, opened, said } = await startBeside(dir);
  try {
    const windowsBefore = await opened.app.evaluate(({ BrowserWindow }) => ({
      app: (
        (globalThis as Record<symbol, unknown>)[
          Symbol.for("infinitary.livePages")
        ] as LivePagesTrial
      ).appWindows().length,
      all: BrowserWindow.getAllWindows().length,
    }));
    const endpoints = {
      a1: await openLivePage(opened, "a", "a1", site.origin),
      a2: await openLivePage(opened, "a", "a2", site.origin),
      b1: await openLivePage(opened, "b", "b1", site.origin),
    };
    const a1 = await connectRelay(endpoints.a1);
    const a2 = await connectRelay(endpoints.a2);
    const b1 = await connectRelay(endpoints.b1);
    for (const client of [a1, a2, b1]) await client.goTo(`${site.origin}/`);

    // Section: pages of one browser share its session; another browser's page sees none of it.
    await a1.evaluate(`localStorage.setItem("kept", "a"); document.cookie = "kept=a; path=/"; 1`);
    expect(await a2.evaluate(`[localStorage.getItem("kept"), document.cookie]`)).toEqual([
      "a",
      "kept=a",
    ]);
    expect(await b1.evaluate(`[localStorage.getItem("kept"), document.cookie]`)).toEqual([
      null,
      "",
    ]);
    // Each browser's session as its pages hold it, named by the cookie only browser a's pages
    // set, to be read again once its last page ended.
    await opened.app.evaluate(
      async ({ webContents }, input) => {
        const kept: Record<string, Electron.Session> = {};
        for (const contents of webContents.getAllWebContents()) {
          if (contents.getURL() !== `${input.origin}/`) continue;
          const cookies = await contents.session.cookies.get({ name: "kept" });
          kept[cookies.length > 0 ? "a" : "b"] = contents.session;
        }
        (globalThis as Record<symbol, unknown>)[Symbol.for(input.slot)] = kept;
      },
      { origin: site.origin, slot: KEPT_SESSIONS },
    );
    expect(await cookiesKept(opened)).toEqual({ a: 1, b: 0 });

    // Section: a sandboxed page with no preload, no Node and no permission.
    expect(
      await b1.evaluate(
        `[typeof process, typeof require, typeof window.infinitary, typeof window.firstmate]`,
      ),
    ).toEqual(["undefined", "undefined", "undefined", "undefined"]);
    expect(
      await b1.evaluate(
        `navigator.permissions.query({ name: "geolocation" }).then((s) => [s.state, Notification.permission])`,
      ),
    ).toEqual(["denied", "denied"]);
    // A request the browser's policy refuses never leaves it, though the site would answer.
    const elsewhere = await fixtureSite();
    try {
      expect(
        await b1.evaluate(
          `fetch(${JSON.stringify(`${elsewhere.origin}/`)}, { mode: "no-cors" }).then(() => "loaded", () => "refused")`,
        ),
      ).toBe("refused");
      expect(elsewhere.answered()).toBe(0);
    } finally {
      await elsewhere.close();
    }

    // Section: each page's hidden owner is a window, never one of the app's own.
    expect(
      await opened.app.evaluate(({ BrowserWindow }) => ({
        app: (
          (globalThis as Record<symbol, unknown>)[
            Symbol.for("infinitary.livePages")
          ] as LivePagesTrial
        ).appWindows().length,
        all: BrowserWindow.getAllWindows().length,
      })),
    ).toEqual({ app: windowsBefore.app, all: windowsBefore.all + 3 });

    // Section: a page that asks to open a window, as a person's click would, opens none:
    // no window and no contents, so nothing it opens lives outside the registry.
    const made = await opened.app.evaluate(({ app, BrowserWindow, webContents }, slot) => {
      const heard: string[] = [];
      const window = () => heard.push("window");
      const contents = () => heard.push("contents");
      app.on("browser-window-created", window);
      app.on("web-contents-created", contents);
      (globalThis as Record<symbol, unknown>)[Symbol.for(slot)] = {
        heard,
        off: () => {
          app.off("browser-window-created", window);
          app.off("web-contents-created", contents);
        },
      };
      return {
        windows: BrowserWindow.getAllWindows().length,
        contents: webContents.getAllWebContents().length,
      };
    }, OPENS_HEARD);
    const asked = (await b1.send("Runtime.evaluate", {
      expression: `window.open(${JSON.stringify(`${site.origin}/`)}, "_blank") === null`,
      userGesture: true,
      returnByValue: true,
    })) as { result: { value?: unknown } };
    await b1.evaluate("1");
    expect({
      refused: asked.result.value,
      ...(await opened.app.evaluate(({ BrowserWindow, webContents }, slot) => {
        const kept = (globalThis as Record<symbol, unknown>)[Symbol.for(slot)] as {
          heard: string[];
          off: () => void;
        };
        kept.off();
        return {
          windows: BrowserWindow.getAllWindows().length,
          contents: webContents.getAllWebContents().length,
          heard: kept.heard,
        };
      }, OPENS_HEARD)),
    }).toEqual({ refused: true, ...made, heard: [] });

    // Section: the relay admits its key's one client from loopback, and only the page protocol.
    const port = new URL(endpoints.a1).port;
    expect(await dial(`ws://127.0.0.1:${port}/not-the-key`)).toBe(404);
    expect(await dial(endpoints.a1, { Origin: site.origin })).toBe(403);
    expect(await dial(endpoints.a1)).toBe(409);
    await expect(a1.send("Page.navigate", { url: `${site.origin}/` })).rejects.toThrow(
      "refused: Page.navigate",
    );
    await expect(a1.send("Target.createTarget", { url: "about:blank" })).rejects.toThrow(
      "refused: Target.createTarget",
    );

    // Section: a closed page takes its relay, owner and contents with it, and its browser's
    // session with its last page; a command still waiting is answered as ended.
    const contentsBefore = await opened.app.evaluate(
      ({ webContents }) => webContents.getAllWebContents().length,
    );
    // A service worker of browser b's runs from here. This journey's own Playwright connection to
    // the program attaches a debugger to every service worker, and Chromium keeps running a worker
    // whose registration is gone for as long as one is attached: the session's end clears this
    // one's registration, waits its time for it, and names it as still running.
    expect(
      await b1.evaluate(
        `navigator.serviceWorker.register("/worker.js").then(() => navigator.serviceWorker.ready).then((ready) => Boolean(ready.active))`,
      ),
    ).toBe(true);
    await expect.poll(() => workersRunning(opened, "b")).toBe(1);
    const waiting = await b1.pending();
    await opened.app.evaluate(() =>
      (
        (globalThis as Record<symbol, unknown>)[
          Symbol.for("infinitary.livePages")
        ] as LivePagesTrial
      ).pages.close("b1"),
    );
    await expect(waiting.answer).rejects.toThrow("refused: the page's relay ended");
    expect(await b1.closed).toBe(1001);
    await expect(dial(endpoints.b1)).rejects.toThrow("ECONNREFUSED");
    expect(await livePageIds(opened)).toEqual(["a1", "a2"]);
    await expect
      .poll(() => opened.app.evaluate(({ webContents }) => webContents.getAllWebContents().length))
      .toBe(contentsBefore - 2);
    // The session waited its time for the worker, then named it before the page was gone.
    await expect
      .poll(() => heard(opened), { timeout: 15_000 })
      .toEqual([
        "ready a1",
        "ready a2",
        "ready b1",
        expect.stringMatching(/^session-ended b fm-live-page-[0-9a-f-]+ 1$/),
        "gone b1 closed",
      ]);
    expect(said()).toContain("service workers: 1 still running");

    // Section: a page whose client leaves ends; a page whose renderer crashes ends.
    a2.close();
    await expect.poll(() => livePageIds(opened)).toEqual(["a1"]);
    await opened.app.evaluate(({ webContents }, origin) => {
      const page = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL() === `${origin}/`);
      page?.forcefullyCrashRenderer();
    }, site.origin);
    await a1.closed;
    await expect.poll(() => livePageIds(opened)).toEqual([]);
    expect(
      await opened.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    ).toBe(windowsBefore.all);
    // Each page was ready once and gone once, and each browser's session ended with its last
    // page, before that page was heard gone; browser a's, with no worker, wholly cleared: its
    // cookie is gone with it.
    await expect
      .poll(() => heard(opened))
      .toEqual([
        "ready a1",
        "ready a2",
        "ready b1",
        expect.stringMatching(/^session-ended b fm-live-page-[0-9a-f-]+ 1$/),
        "gone b1 closed",
        "gone a2 client-gone",
        expect.stringMatching(/^session-ended a fm-live-page-[0-9a-f-]+ 0$/),
        expect.stringMatching(/^gone a1 (crashed|protocol-detached)$/),
      ]);
    expect(await cookiesKept(opened)).toEqual({ a: 0, b: 0 });

    // Section: no relay's key is in what either program said or kept.
    for (const endpoint of Object.values(endpoints)) {
      const key = new URL(endpoint).pathname.split("/")[1] ?? "";
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      expect(said()).not.toContain(key);
      expect(filesHolding(dir, key)).toEqual([]);
      expect(filesHolding(opened.diagnosticsDir, key)).toEqual([]);
    }

    // Section: the computer shuts down with a page open: a quit for good is never held, and the
    // program ends the page and clears its browser's session before it exits, answering what its
    // client still waits for; the command goes on. The shutdown is the program's own event, so
    // this is the quit the shutdown marks, not macOS's own order of ending programs.
    await tapHeard(opened);
    const last = await connectRelay(await openLivePage(opened, "c", "c1", site.origin));
    const lastWaiting = await last.pending();
    const ended = opened.app.waitForEvent("close", { timeout: 60_000 });
    await opened.app.evaluate(({ app, powerMonitor }) => {
      powerMonitor.emit("shutdown");
      setTimeout(() => app.quit(), 0);
    });
    await expect(lastWaiting.answer).rejects.toThrow("refused: the page's relay ended");
    expect(await last.closed).toBe(1001);
    await ended;
    expect(ran.child.exitCode).toBeNull();
    await expect
      .poll(() => heardSaid(said))
      .toEqual([
        "ready c1",
        expect.stringMatching(/^session-ended c fm-live-page-[0-9a-f-]+ 0$/),
        "gone c1 program-ends",
      ]);
  } finally {
    await endWindowProgram(opened);
    await site.close();
  }
});

test("a live page outlasts the window's reload, close and quit, and a launch brings the same window back", async () => {
  test.setTimeout(300_000);
  const site = await fixtureSite();
  const dir = scratchDir("infinitary-live-pages-lifetime-");
  const { ran, opened } = await startBeside(dir);
  try {
    const page = await connectRelay(await openLivePage(opened, "a", "kept", site.origin));
    await page.goTo(`${site.origin}/`);
    await page.evaluate("window.kept = 41; 1");
    const kept = () => page.evaluate("window.kept");
    const pid = await opened.app.evaluate(() => process.pid);
    const dockShown = await opened.app.evaluate(({ app }) => app.dock?.isVisible() ?? null);

    const present = () =>
      opened.app.evaluate(() => {
        const trial = (globalThis as Record<symbol, unknown>)[
          Symbol.for("infinitary.livePages")
        ] as LivePagesTrial;
        const win = trial.personWindows()[0];
        if (!win) return "no window";
        return trial.pages.present("kept", win, {
          x: 0,
          y: 0,
          width: 400,
          height: 300,
        });
      });
    const shownInWindow = () =>
      opened.app.evaluate(() => {
        const trial = (globalThis as Record<symbol, unknown>)[
          Symbol.for("infinitary.livePages")
        ] as LivePagesTrial;
        const win = trial.personWindows()[0];
        return Boolean(win) && trial.pages.shownIn("kept") === win;
      });

    // Section: presented and fenced, the person's keys wait while the relay's input reaches the page.
    expect(await present()).toBe("presented");
    expect(await shownInWindow()).toBe(true);
    // The shield sits above the page: the last view the window holds is the shield's empty page.
    await expect
      .poll(() =>
        opened.app.evaluate(() => {
          const trial = (globalThis as Record<symbol, unknown>)[
            Symbol.for("infinitary.livePages")
          ] as LivePagesTrial;
          return (
            trial
              .personWindows()[0]
              ?.contentView.children.map((view) =>
                "webContents" in view
                  ? (view as Electron.WebContentsView).webContents.getURL()
                  : "",
              ) ?? []
          );
        }),
      )
      .toEqual([`${site.origin}/`, expect.stringMatching(/^data:text\/html,/)]);
    await page.evaluate(`document.getElementById("typed").focus(); 1`);
    const personTypes = (key: string) =>
      opened.app.evaluate(
        ({ webContents }, input) => {
          const contents = webContents
            .getAllWebContents()
            .find((each) => each.getURL() === `${input.origin}/`);
          contents?.sendInputEvent({ type: "keyDown", keyCode: input.key });
          contents?.sendInputEvent({ type: "char", keyCode: input.key });
          contents?.sendInputEvent({ type: "keyUp", keyCode: input.key });
        },
        { origin: site.origin, key },
      );
    await personTypes("x");
    await page.send("Input.insertText", { text: "crew" });
    await expect.poll(() => page.evaluate(`document.getElementById("typed").value`)).toBe("crew");
    await opened.app.evaluate(() =>
      (
        (globalThis as Record<symbol, unknown>)[
          Symbol.for("infinitary.livePages")
        ] as LivePagesTrial
      ).pages.fence("kept", false),
    );
    await personTypes("y");
    await expect.poll(() => page.evaluate(`document.getElementById("typed").value`)).toBe("crewy");

    // Section: the window's renderer reloads; the page goes back to its owner, still the same page.
    await opened.app.evaluate(() =>
      (
        (globalThis as Record<symbol, unknown>)[
          Symbol.for("infinitary.livePages")
        ] as LivePagesTrial
      )
        .personWindows()[0]
        ?.webContents.reload(),
    );
    await expect.poll(shownInWindow).toBe(false);
    expect(await kept()).toBe(41);

    // Section: the window closes, then the person quits; the program stays, unseen, with its page.
    await opened.page.waitForLoadState("load");
    expect(await present()).toBe("presented");
    await opened.app.evaluate(({ app }) => {
      const trial = (globalThis as Record<symbol, unknown>)[
        Symbol.for("infinitary.livePages")
      ] as LivePagesTrial;
      trial.personWindows()[0]?.close();
      // Closing the last window already quits where closing does not keep the app working.
      setTimeout(() => {
        if (!trial.lifetime.holdsQuit()) app.quit();
      }, 500);
    });
    await expect
      .poll(() =>
        opened.app.evaluate(() =>
          (
            (globalThis as Record<symbol, unknown>)[
              Symbol.for("infinitary.livePages")
            ] as LivePagesTrial
          ).lifetime.holdsQuit(),
        ),
      )
      .toBe(true);
    expect(await kept()).toBe(41);
    // macOS reports the Dock icon hidden a moment after the app asks.
    await expect
      .poll(() =>
        opened.app.evaluate(({ app }) => ({
          shown: (
            (globalThis as Record<symbol, unknown>)[
              Symbol.for("infinitary.livePages")
            ] as LivePagesTrial
          )
            .appWindows()
            .filter((win: Electron.BrowserWindow) => win.isVisible()).length,
          dock: app.dock?.isVisible() ?? null,
        })),
      )
      .toEqual({ shown: 0, dock: dockShown === null ? null : false });
    expect(ran.child.exitCode).toBeNull();
    // A window of the app that shows while the quit is held, as the card overlay does at its key,
    // is hidden again. It is see-through, so a run on a shown screen never flashes it.
    await opened.app.evaluate(({ BrowserWindow }, slot) => {
      const win = new BrowserWindow({ show: false, width: 200, height: 200, opacity: 0 });
      (globalThis as Record<symbol, unknown>)[Symbol.for(slot)] = win;
      win.showInactive();
    }, SHOWN_WHILE_HELD);
    await expect
      .poll(() =>
        opened.app.evaluate((_electron, slot) => {
          const win = (globalThis as Record<symbol, unknown>)[
            Symbol.for(slot)
          ] as Electron.BrowserWindow;
          return win.isVisible();
        }, SHOWN_WHILE_HELD),
      )
      .toBe(false);
    // The hold sits on the window itself while it waits; a window that closes meanwhile is let
    // go then, keeping nothing of the hold, and the quit stays held.
    const holdOn = () =>
      opened.app.evaluate((_electron, slot) => {
        const win = (globalThis as Record<symbol, unknown>)[
          Symbol.for(slot)
        ] as Electron.BrowserWindow;
        return Object.hasOwn(win, "show") || Object.hasOwn(win, "showInactive");
      }, SHOWN_WHILE_HELD);
    expect(await holdOn()).toBe(true);
    expect(
      await opened.app.evaluate((_electron, slot) => {
        const win = (globalThis as Record<symbol, unknown>)[
          Symbol.for(slot)
        ] as Electron.BrowserWindow;
        win.destroy();
        return (
          (globalThis as Record<symbol, unknown>)[
            Symbol.for("infinitary.livePages")
          ] as LivePagesTrial
        ).lifetime.holdsQuit();
      }, SHOWN_WHILE_HELD),
    ).toBe(true);
    await expect.poll(holdOn).toBe(false);

    // Section: a launch while it waits brings the same program's window back, and its Dock icon.
    const again = spawn(
      electronPath as unknown as string,
      [...STAND_IN_KEY_SWITCHES, builtAppDir(), `--user-data-dir=${dir}`],
      {
        env: {
          ...hermeticEnv({
            userDataDir: dir,
            homeDir: opened.homeDir,
            loopbackPort: String(await claimedPort()),
          }),
          INFINITARY_CLAUDE_CLI: writeMockClaudeClient(defaultClaudeStubDir(dir)),
          ...TRIAL_ENV,
        },
        cwd: scratchDir("infinitary-live-pages-again-cwd-"),
      },
    );
    expect(await new Promise((resolve) => again.once("exit", resolve))).toBe(0);
    await expect
      .poll(() =>
        opened.app.evaluate(() => {
          const trial = (globalThis as Record<symbol, unknown>)[
            Symbol.for("infinitary.livePages")
          ] as LivePagesTrial;
          return !trial.lifetime.holdsQuit() && trial.personWindows().length > 0;
        }),
      )
      .toBe(true);
    expect(await opened.app.evaluate(() => process.pid)).toBe(pid);
    await expect
      .poll(() => opened.app.evaluate(({ app }) => app.dock?.isVisible() ?? null))
      .toBe(dockShown);
    expect(await kept()).toBe(41);

    // Section: quit again, then the last live page ends: the waiting program ends with it.
    const ended = opened.app.waitForEvent("close", { timeout: 60_000 });
    await opened.app.evaluate(({ app }) => {
      setTimeout(() => app.quit(), 0);
    });
    await expect
      .poll(() =>
        opened.app.evaluate(() =>
          (
            (globalThis as Record<symbol, unknown>)[
              Symbol.for("infinitary.livePages")
            ] as LivePagesTrial
          ).lifetime.holdsQuit(),
        ),
      )
      .toBe(true);
    page.close();
    await ended;
    expect(ran.child.exitCode).toBeNull();
  } finally {
    await endWindowProgram(opened);
    await site.close();
  }
});

/**
 * The person stops the command from Settings while a page is open
 * (docs/run.md, "Quit and Stop"): Stop, pressed twice, stops the command as
 * it does with none, and the window says so and keeps the page until its
 * client leaves, as the stopped command's own would. Start it here then
 * starts the app again for good: the page ends with the program, its
 * browser's session cleared, and the quit is never held. An isolated window
 * notes the start it asks for in a file.
 */
test("a live page leaves the command's Stop as it was, and Start it here ends the page with its program", async () => {
  test.setTimeout(240_000);
  const site = await fixtureSite();
  const dir = scratchDir("infinitary-live-pages-stop-");
  const relaunchNote = join(scratchDir("infinitary-live-pages-stop-relaunch-"), "relaunch.json");
  const { ran, opened, said } = await startBeside(dir, {
    env: { INFINITARY_RELAUNCH_NOTE: relaunchNote },
  });
  try {
    await tapHeard(opened);
    const page = await connectRelay(await openLivePage(opened, "a", "s1", site.origin));
    await page.goTo(`${site.origin}/`);
    await page.evaluate("window.kept = 7; 1");

    // Section: the person stops the command from Settings; the window says so and still holds the page.
    await opened.page.getByRole("button", { name: "Settings" }).click();
    const stop = settingRow(opened.page, "stop-command").getByRole("button");
    await expect(stop).toContainText(COMMAND_STOP_WORDS.stop);
    await pressKey(stop, "Enter");
    await expect(stop).toContainText(COMMAND_STOP_WORDS.confirm);
    await pressKey(stop, "Enter");
    expect(await ran.exited, ran.error()).toBe(0);
    const notice = opened.page.locator("[data-command-stopped]");
    await expect(notice).toHaveAttribute("data-command-stopped", "stopped", { timeout: 60_000 });
    expect(await page.evaluate("window.kept")).toBe(7);
    expect(await livePageIds(opened)).toEqual(["s1"]);

    // Section: Start it here, by key, while a command of the page's client still waits.
    const waiting = await page.pending();
    const quit = notice.getByRole("button", { name: COMMAND_NOTICE_WORDS.quit });
    const startHere = notice.getByRole("button", { name: COMMAND_NOTICE_WORDS.startHere });
    await expect(quit).toBeFocused();
    await pressKey(quit, "Tab");
    await expect(startHere).toBeFocused();
    await pressKeyEndingApp(opened.app, startHere, "Enter");
    await expect(waiting.answer).rejects.toThrow("refused: the page's relay ended");
    expect(await page.closed).toBe(1001);
    await expect
      .poll(() => heardSaid(said))
      .toEqual([
        "ready s1",
        expect.stringMatching(/^session-ended a fm-live-page-[0-9a-f-]+ 0$/),
        "gone s1 program-ends",
      ]);
    expect(JSON.parse(readFileSync(relaunchNote, "utf8"))).toContain(START_HERE_ARG);
  } finally {
    await endWindowProgram(opened);
    await site.close();
  }
});

/**
 * The person resets Infinitary from the window beside the command while a
 * page is open (docs/reset.md, "A first mate with no window"): the window's
 * own reset, confirmed by the system's confirmation stand-in, ends the run
 * and starts the app again for good, so the page ends with the program, its
 * browser's session cleared, and the quit is never held. An isolated window
 * notes the start it asks for in a file, and an isolated folder's reset
 * reaches nothing outside it.
 */
test("a reset from the window beside a command ends its live page with the program", async () => {
  test.setTimeout(240_000);
  const site = await fixtureSite();
  const dir = scratchDir("infinitary-live-pages-reset-");
  const relaunchNote = join(scratchDir("infinitary-live-pages-reset-relaunch-"), "relaunch.json");
  const { ran, opened, said } = await startBeside(dir, {
    env: { INFINITARY_RELAUNCH_NOTE: relaunchNote },
    launch: (options) => launchSecrets(options),
  });
  try {
    await tapHeard(opened);
    const page = await connectRelay(await openLivePage(opened, "a", "r1", site.origin));
    await page.goTo(`${site.origin}/`);
    const waiting = await page.pending();

    await opened.app.evaluate(() => {
      (globalThis as SecretsJourneyGlobal).secretsJourney.confirmation = true;
    });
    const exited = new Promise<void>((done) => opened.app.process().once("exit", () => done()));
    await opened.page.getByRole("button", { name: "Settings" }).click();
    const row = settingRow(opened.page, "reset-infinitary");
    await row.getByRole("button", { name: m.settingsGeneralResetButton(), exact: true }).click();
    await row.getByRole("button", { name: m.settingsGeneralReset(), exact: true }).click();
    await expect(waiting.answer).rejects.toThrow("refused: the page's relay ended");
    expect(await page.closed).toBe(1001);
    await exited;
    expect(await ran.exited, ran.error()).toBe(0);
    await expect
      .poll(() => heardSaid(said))
      .toEqual([
        "ready r1",
        expect.stringMatching(/^session-ended a fm-live-page-[0-9a-f-]+ 0$/),
        "gone r1 program-ends",
      ]);
    // The start it asks for is the program's own on its folder, never the command's.
    const asked = JSON.parse(readFileSync(relaunchNote, "utf8")) as string[];
    expect(asked).toContain(`--user-data-dir=${dir}`);
    expect(asked).not.toContain("run");
  } finally {
    await endWindowProgram(opened);
    await site.close();
    // The app's next start would finish the reset; this journey starts none.
    rmSync(`${dir}${RESET_MARK_SUFFIX}`, { force: true });
  }
});

/**
 * The person updates from the window beside a command while a page is open
 * (docs/task-browser.md, "A live page in the window"): the update's own
 * preparation ends the page, its relay and its browser's session, and then
 * the program quits, as a release's install does before macOS replaces the
 * copy. The stand-in takes those steps and replaces nothing; a signed copy's
 * replacement is proved apart (docs/alpha.md, "Isolated signed verification").
 */
test("an update from the window beside a command ends its live page before the program quits", async () => {
  test.setTimeout(240_000);
  const site = await fixtureSite();
  const dir = scratchDir("infinitary-live-pages-update-");
  const offered = "999.0.0";
  const { ran, opened, said } = await startBeside(dir, {
    env: { INFINITARY_MAC_UPDATE_STAND_IN: offered, INFINITARY_MAC_UPDATE_STAND_IN_QUITS: "1" },
  });
  try {
    await tapHeard(opened);
    // The program's quit beginning, said among what the page hears, so the order shows.
    await opened.app.evaluate(({ app }) => {
      const { heard } = (globalThis as Record<symbol, unknown>)[
        Symbol.for("infinitary.livePages")
      ] as LivePagesTrial;
      app.once("before-quit", () => heard.push("quit"));
    });
    const page = await connectRelay(await openLivePage(opened, "a", "u1", site.origin));
    await page.goTo(`${site.origin}/`);
    const waiting = await page.pending();

    // Section: the person chooses Update and restart from the window's update button.
    await expect
      .poll(() => opened.page.evaluate(() => window.infinitary.update.status()), {
        timeout: 60_000,
      })
      .toMatchObject({ updateAvailable: true, latestVersion: offered });
    await pressKey(opened.page.getByRole("button", { name: /Update available/ }), "Enter");
    const restart = opened.page
      .locator("[data-update-channel]")
      .getByRole("button", { name: UPDATE_WORDS.restart });
    await pressKeyEndingApp(opened.app, restart, "Enter");

    // Section: the page ended before the program did, and the command ended with the update's
    // exit, for its starter to start the new copy.
    await expect(waiting.answer).rejects.toThrow("refused: the page's relay ended");
    expect(await page.closed).toBe(1001);
    expect(await ran.exited, ran.error()).toBe(RUN_UPDATED_EXIT);
    await expect
      .poll(() => heardSaid(said))
      .toEqual([
        "ready u1",
        expect.stringMatching(/^session-ended a fm-live-page-[0-9a-f-]+ 0$/),
        "gone u1 program-ends",
        "quit",
      ]);
  } finally {
    await endWindowProgram(opened);
    await site.close();
  }
});
