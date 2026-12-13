import { once } from "node:events";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { deferred } from "../helpers/deferred";
import { scratchDir } from "../helpers/scratchDirs";
import { seedMockModelCatalog } from "./accountFixtures";
import { endCommands, run, runEnv } from "./commandRun";
import { type LaunchedApp, launchApp } from "./launch";
import { mockModelsJson } from "./mockModels";
import { SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { promptInput } from "./prompt";
import { expandDock, pressRow, recordCard, taskFact } from "./rails";
import {
  WINDOW_ADAPTER_LOST,
  WINDOW_ADAPTER_MARKER,
  WINDOW_ADAPTER_ORDINARY,
  WINDOW_ADAPTER_PICTURE,
  WINDOW_ADAPTER_REPORT,
  windowTaskAdapter,
} from "./scenarios/windowTaskAdapter";
import { canvasReading, closeSite, onPage, stopTaskBrowsers } from "./taskBrowser";

/**
 * INFI-68's background adapter: a task previews a sample statement on a loopback site.
 * The fixture owns both sites and the mock provider; the background and window share
 * only the disposable app scope. No sign-in, payment or real download target is used.
 */
for (const [mode, label] of [
  ["native", "the background drives the window's original POST popup and never reloads its form"],
  ["ordinary", "a split-browser open outside the fixture stays hidden and admits a blank popup"],
  ["lost", "window-program loss ends a pending navigation without repeating it"],
] as const)
  test(label, async () => {
    test.setTimeout(180_000);
    const userDataDir = scratchDir("infinitary-window-task-page-adapter-");
    const posted: { method: string | undefined; body: string }[] = [];
    const userAgents: string[] = [];
    let downloads = 0;
    let blockedHits = 0;
    let pendingHits = 0;
    const pending = deferred<void>();
    const pendingClosed = deferred<void>();
    const unrelated = createServer((_request, response) => {
      blockedHits++;
      response.end("This separate origin never received permission");
    });
    await new Promise<void>((ready) => unrelated.listen(0, "127.0.0.1", ready));
    const unrelatedPort = (unrelated.address() as AddressInfo).port;
    const site = createServer(async (request, response) => {
      const type = { "content-type": "text/html; charset=utf-8" };
      userAgents.push(request.headers["user-agent"] ?? "");
      switch (request.url) {
        case "/pending":
          pendingHits++;
          pending.resolve();
          response.once("close", () => pendingClosed.resolve());
          break;
        case "/statement": {
          let body = "";
          for await (const chunk of request) body += String(chunk);
          posted.push({ method: request.method, body });
          response
            .writeHead(200, type)
            .end(`<!doctype html><title>Statement preview</title><h1>Statement preview</h1>
            <input type="file" id="statement-file" hidden>
            <button id="choose">Choose statement file</button>
            <script>document.querySelector('#choose').onclick = () => document.querySelector('#statement-file').click()</script>`);
          break;
        }
        case "/statement.csv":
          downloads++;
          response
            .writeHead(200, {
              "content-type": "text/csv",
              "content-disposition": 'attachment; filename="statement.csv"',
            })
            .end("month,total\nApril,46.50\n");
          break;
        default:
          response.writeHead(200, type).end(`<!doctype html><title>Monthly statement</title>
          <h1>Monthly statement</h1><a href="/statement.csv">Download statement</a>
          <img src="http://127.0.0.1:${unrelatedPort}/logo.png" alt="">
          <img src="https://statement-assets.example/logo.png" alt="">
          <button onclick="window.open('', '_blank')">Open blank statement</button>
          <form method="post" action="/statement" target="_blank" rel="opener">
            <input type="hidden" name="month" value="April">
            <button type="submit">Preview statement</button>
          </form>`);
      }
    });
    await new Promise<void>((ready) => site.listen(0, "127.0.0.1", ready));
    const address = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    const provider = await startMockProvider({ scenarios: [windowTaskAdapter] });
    let launched: LaunchedApp | undefined;
    try {
      seedMockModelCatalog(userDataDir, mockModelsJson(provider.port));
      const command = run(
        await runEnv(userDataDir, {
          INFINITARY_WINDOW_TASK_PAGE_ADAPTER_TRIAL:
            mode === "ordinary" ? `${address}different-fixture` : address,
          INFINITARY_TASK_BROWSER_HOSTS: JSON.stringify({
            "statement-assets.example": ["127.0.0.1"],
          }),
        }),
      );
      await command.started();
      launched = await launchApp({
        userDataDir,
        reuseMockProvider: provider,
        env: { INFINITARY_LIVE_PAGES_TRIAL: "1" },
      });
      const { app, page } = launched;
      expect(app.process().pid).not.toBe(command.child.pid);
      const suffix =
        mode === "ordinary" ? WINDOW_ADAPTER_ORDINARY : mode === "lost" ? WINDOW_ADAPTER_LOST : "";
      const title = `${WINDOW_ADAPTER_MARKER}${address}${suffix}`;
      await promptInput(page).fill(`${SPAWN_PROMPT_MARKER} ${title}`);
      await promptInput(page).press("Enter");
      const detail = (opened: Page = page) =>
        opened.evaluate(async (wanted) => {
          const task = (await window.infinitary.tasks.board()).tasks.find(
            (row) => row.title === wanted,
          );
          return task ? window.infinitary.tasks.detail(task.id) : null;
        }, title);
      if (mode === "lost") {
        await pending.promise;
        expect(await onPage(app, address, "document.title")).toBe("Monthly statement");
        const child = app.process();
        const exited = once(child, "exit");
        expect(child.kill("SIGKILL")).toBe(true);
        await exited;
        await pendingClosed.promise;
        await launched.close();
        launched = await launchApp({ userDataDir, reuseMockProvider: provider });
        const reopened = launched.page;
        await expect
          .poll(async () => (await detail(reopened))?.browser)
          .toMatchObject({ state: "stopped", stopped: "gone" });
        expect(pendingHits).toBe(1);
        const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
        if (evidence)
          writeFileSync(
            join(evidence, "window-adapter-link-loss.txt"),
            JSON.stringify({
              pendingHits,
              browser: (await detail(reopened))?.browser,
            }),
          );
        return;
      }
      if (mode === "ordinary") {
        await expect
          .poll(async () => (await detail())?.outcome ?? "", { timeout: 60_000 })
          .toContain("Monthly statement");
        await expect
          .poll(async () => {
            const browser = (await detail())?.browser;
            return browser?.state === "open" ? browser.pages?.length : undefined;
          })
          .toBe(2);
        expect(await onPage(app, address, "location.pathname")).toBeNull();
        await stopTaskBrowsers(page);
        return;
      }
      await expect
        .poll(
          async () => {
            const browser = (await detail())?.browser;
            return browser?.state === "open" ? browser.url : undefined;
          },
          { timeout: 60_000 },
        )
        .toBe(`${address}statement`);
      await expect.poll(provider.heldThreadAnswers).toBe(1);
      const readOpener = () => onPage(app, `${address}statement`, "window.opener?.document.title");
      await expect.poll(readOpener).toBe("Monthly statement");
      const opener = await readOpener();
      const watched = await detail();
      if (!watched) throw new Error("The background lost the statement task");
      await expandDock(page, "now");
      await pressRow(page, watched.key);
      await taskFact(recordCard(page), "browser").locator("[data-browser-open]").click();
      await expect.poll(async () => (await canvasReading(page)).frames).toBeGreaterThan(0);
      const watch = await canvasReading(page);
      const permission = await onPage(
        app,
        `${address}statement`,
        `Promise.all([
      navigator.permissions.query({name: 'notifications'}),
      navigator.permissions.query({name: 'clipboard-read'})
    ]).then(results => results.map(result => result.state))`,
      );
      expect(permission).toEqual(["denied", "denied"]);
      expect(userAgents[0]).toMatch(/Chrome\//);
      expect(userAgents[0]).not.toMatch(/Electron\/|Infinitary\//i);
      expect(posted).toEqual([{ method: "POST", body: "month=April" }]);
      expect(downloads).toBe(1);
      expect(blockedHits).toBe(0);
      provider.releaseThreadAnswer(1);
      await expect
        .poll(async () => (await detail())?.outcome ?? "", { timeout: 60_000 })
        .toContain(WINDOW_ADAPTER_REPORT);
      const task = await detail();
      if (!task) throw new Error("The background lost the statement task");
      const outcome = task.outcome ?? "";
      expect(outcome).toContain("Monthly statement");
      expect(outcome).toContain("Statement preview");
      expect(outcome).toContain("The browser cancelled downloads without keeping files");
      expect(outcome).toContain("The page asks for a file");
      expect(outcome).toContain("statement-assets.example");
      expect(outcome).toContain("refused at the connection");
      expect(outcome).toContain("Did not reload: this page is the answer to a form that was sent");
      expect(outcome).toContain(`${WINDOW_ADAPTER_PICTURE}.png`);
      expect(posted).toHaveLength(1);
      const taskEvidence = join(userDataDir, "crewmates", task.id, "evidence");
      const picture = join(taskEvidence, `${WINDOW_ADAPTER_PICTURE}.png`);
      const png = readFileSync(picture);
      expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
      expect(png.readUInt32BE(16)).toBeGreaterThan(0);
      expect(png.readUInt32BE(20)).toBeGreaterThan(0);
      expect(existsSync(join(taskEvidence, "downloads", "statement.csv"))).toBe(false);
      await app.evaluate(({ webContents }, url) => {
        const root = webContents.getAllWebContents().find((contents) => contents.getURL() === url);
        if (!root) throw new Error("The window no longer owns the statement page");
        root.forcefullyCrashRenderer();
      }, address);
      await expect
        .poll(async () => (await detail())?.browser)
        .toMatchObject({ state: "stopped", stopped: "gone" });
      await expect.poll(() => onPage(app, address, "location.pathname")).toBeNull();
      expect(posted).toHaveLength(1);
      const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
      if (evidence) {
        copyFileSync(picture, join(evidence, "window-adapter-statement.png"));
        writeFileSync(
          join(evidence, "window-adapter-readings.txt"),
          `${outcome}\n\n${JSON.stringify({ opener, posted, downloads, blockedHits, watch, permission, userAgents }, null, 2)}\n`,
        );
      }
    } finally {
      await launched?.close();
      endCommands();
      await Promise.all([provider.close(), closeSite(site), closeSite(unrelated)]);
    }
  });
