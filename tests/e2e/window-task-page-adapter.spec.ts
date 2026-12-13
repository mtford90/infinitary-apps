import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { TASK_BROWSER_PAGE } from "@shared/taskBrowser";
import { scratchDir } from "../helpers/scratchDirs";
import { seedMockModelCatalog } from "./accountFixtures";
import { endCommands, run, runEnv } from "./commandRun";
import { type LaunchedApp, launchApp } from "./launch";
import { mockModelsJson } from "./mockModels";
import { SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { promptInput } from "./prompt";
import {
  WINDOW_ADAPTER_MARKER,
  WINDOW_ADAPTER_PICTURE,
  WINDOW_ADAPTER_REPORT,
  windowTaskAdapter,
} from "./scenarios/windowTaskAdapter";
import { closeSite, onPage, stopTaskBrowsers } from "./taskBrowser";

/**
 * INFI-68's background adapter: a task previews a sample statement on a loopback site.
 * The fixture owns both sites and the mock provider; the background and window share
 * only the disposable app scope. No sign-in, payment or real download target is used.
 */
test("the background drives the window's original POST popup and never reloads its form", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-window-task-page-adapter-");
  const posted: { method: string | undefined; body: string }[] = [];
  let downloads = 0;
  let blockedHits = 0;
  const unrelated = createServer((_request, response) => {
    blockedHits++;
    response.end("This separate origin never received permission");
  });
  await new Promise<void>((ready) => unrelated.listen(0, "127.0.0.1", ready));
  const unrelatedPort = (unrelated.address() as AddressInfo).port;
  const site = createServer(async (request, response) => {
    const type = { "content-type": "text/html; charset=utf-8" };
    switch (request.url) {
      case "/statement": {
        let body = "";
        for await (const chunk of request) body += String(chunk);
        posted.push({ method: request.method, body });
        response
          .writeHead(200, type)
          .end("<!doctype html><title>Statement preview</title><h1>Statement preview</h1>");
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
      await runEnv(userDataDir, { INFINITARY_WINDOW_TASK_PAGE_ADAPTER_TRIAL: "1" }),
    );
    await command.started();
    launched = await launchApp({
      userDataDir,
      reuseMockProvider: provider,
      env: { INFINITARY_LIVE_PAGES_TRIAL: "1" },
    });
    const { app, page } = launched;
    expect(app.process().pid).not.toBe(command.child.pid);
    const title = `${WINDOW_ADAPTER_MARKER}${address}`;
    await promptInput(page).fill(`${SPAWN_PROMPT_MARKER} ${title}`);
    await promptInput(page).press("Enter");
    const detail = () =>
      page.evaluate(async (wanted) => {
        const task = (await window.infinitary.tasks.board()).tasks.find(
          (row) => row.title === wanted,
        );
        return task ? window.infinitary.tasks.detail(task.id) : null;
      }, title);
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
    const opener = await onPage(app, `${address}statement`, "window.opener?.document.title");
    expect(opener).toBe("Monthly statement");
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
    expect(outcome).toContain("nothing was kept");
    expect(outcome).toContain("Did not reload: this page is the answer to a form that was sent");
    expect(outcome).toContain(`${WINDOW_ADAPTER_PICTURE}.png`);
    expect(posted).toHaveLength(1);
    const taskEvidence = join(userDataDir, "crewmates", task.id, "evidence");
    const picture = join(taskEvidence, `${WINDOW_ADAPTER_PICTURE}.png`);
    const png = readFileSync(picture);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
      TASK_BROWSER_PAGE.width,
      TASK_BROWSER_PAGE.height,
    ]);
    expect(existsSync(join(taskEvidence, "downloads", "statement.csv"))).toBe(false);
    await stopTaskBrowsers(page);
    await expect.poll(() => onPage(app, address, "location.pathname")).toBeNull();
    const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidence) {
      copyFileSync(picture, join(evidence, "window-adapter-statement.png"));
      writeFileSync(
        join(evidence, "window-adapter-readings.txt"),
        `${outcome}\n\n${JSON.stringify({ opener, posted, downloads, blockedHits }, null, 2)}\n`,
      );
    }
  } finally {
    await launched?.close();
    endCommands();
    await Promise.all([provider.close(), closeSite(site), closeSite(unrelated)]);
  }
});
