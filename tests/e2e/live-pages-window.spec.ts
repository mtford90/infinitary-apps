import { spawn } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import electronPath from "electron";
import { WebSocket } from "ws";
import type { LivePagesTrial } from "../../src/main/livePages/windowProgram";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { endCommands, run, runEnv } from "./commandRun";
import {
  builtAppDir,
  defaultClaudeStubDir,
  hermeticEnv,
  type LaunchedApp,
  launchApp,
} from "./launch";
import { writeMockClaudeClient } from "./mockClaudeClient";

/**
 * The window opened beside a command keeps live task pages
 * (docs/task-browser.md, "A live page in the window"; INFI-68's plan for
 * the window's live pages). Nothing opens one yet but this journey, through
 * the source build's trial switch. Data: a loopback fixture site with one
 * page. Shared resources: one command and its window on their own loopback
 * port; each relay client is this test's own socket.
 */

test.afterEach(endCommands);

/** Lets a source build's journey reach the window program's live pages (src/main/livePages/windowProgram.ts). */
const TRIAL_ENV = { INFINITARY_LIVE_PAGES_TRIAL: "1" };

/** A loopback site with one page and a text field, counting the requests it answered. */
async function fixtureSite() {
  let answered = 0;
  const server = createServer((_request, response) => {
    answered++;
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
  readonly closed: Promise<void>;

  constructor(private readonly ws: WebSocket) {
    ws.on("message", (data) => {
      const frame = JSON.parse(String(data)) as Record<string, unknown>;
      if (typeof frame.id === "number") this.waiting.get(frame.id)?.(frame);
    });
    this.closed = new Promise((resolve) => ws.once("close", () => resolve()));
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

function livePageIds(opened: LaunchedApp): Promise<string[]> {
  return opened.app.evaluate(() =>
    (
      (globalThis as Record<symbol, unknown>)[Symbol.for("infinitary.livePages")] as LivePagesTrial
    ).pages.ids(),
  );
}

async function startBeside(dir: string) {
  const ran = run(await runEnv(dir));
  await ran.started();
  const opened = await launchApp({ userDataDir: dir, env: TRIAL_ENV });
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
  const { opened, said } = await startBeside(dir);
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

    // Section: a closed page takes its relay, owner and contents with it.
    const contentsBefore = await opened.app.evaluate(
      ({ webContents }) => webContents.getAllWebContents().length,
    );
    await opened.app.evaluate(() =>
      (
        (globalThis as Record<symbol, unknown>)[
          Symbol.for("infinitary.livePages")
        ] as LivePagesTrial
      ).pages.close("b1"),
    );
    await b1.closed;
    await expect(dial(endpoints.b1)).rejects.toThrow("ECONNREFUSED");
    expect(await livePageIds(opened)).toEqual(["a1", "a2"]);
    await expect
      .poll(() => opened.app.evaluate(({ webContents }) => webContents.getAllWebContents().length))
      .toBe(contentsBefore - 2);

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

    // Section: no relay's key is in what either program said or kept.
    for (const endpoint of Object.values(endpoints)) {
      const key = new URL(endpoint).pathname.slice(1);
      expect(said()).not.toContain(key);
      expect(filesHolding(dir, key)).toEqual([]);
      expect(filesHolding(opened.diagnosticsDir, key)).toEqual([]);
    }
  } finally {
    // A live page would hold the window program's quit; close every page before it quits.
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
    expect(
      await opened.app.evaluate(({ app }) => ({
        shown: (
          (globalThis as Record<symbol, unknown>)[
            Symbol.for("infinitary.livePages")
          ] as LivePagesTrial
        )
          .appWindows()
          .filter((win: Electron.BrowserWindow) => win.isVisible()).length,
        dock: app.dock?.isVisible() ?? null,
      })),
    ).toEqual({ shown: 0, dock: dockShown === null ? null : false });
    expect(ran.child.exitCode).toBeNull();

    // Section: a launch while it waits brings the same program's window back, and its Dock icon.
    const again = spawn(
      electronPath as unknown as string,
      [builtAppDir(), `--user-data-dir=${dir}`],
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
    expect(await opened.app.evaluate(({ app }) => app.dock?.isVisible() ?? null)).toBe(dockShown);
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
    // A live page would hold the window program's quit; close every page before it quits.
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
    await site.close();
  }
});
