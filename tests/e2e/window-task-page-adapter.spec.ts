import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { ALLOW_ONCE_LABEL, RETURN_CONTROL_LABEL, TAKE_CONTROL_LABEL } from "@shared/taskBrowser";
import { contractChange } from "../../src/core/connection/contractChanges";
import { dialLocalDoor } from "../../src/core/connection/localDoor";
import { appPathsFor } from "../../src/core/paths";
import type { DeviceGrant } from "../../src/shared/devices";
import { LIVE_PAGE_PROGRAM } from "../../src/shared/livePageProgram";
import { type ConnectionClient, connectClient } from "../helpers/connectionClient";
import { scratchDir } from "../helpers/scratchDirs";
import { seedMockModelCatalog } from "./accountFixtures";
import { endCommands, run, runEnv } from "./commandRun";
import { seedRepo } from "./githubStub";
import { takeTurn } from "./inputQueue";
import { type LaunchedApp, launchApp } from "./launch";
import { mockModelsJson } from "./mockModels";
import { SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { promptInput } from "./prompt";
import { expandDock, pressRow, recordCard, taskFact } from "./rails";
import {
  MOCK_SAVED_ACTION,
  MOCK_SAVED_CARD_TITLE,
  TASK_BROWSER_SAVED_MARKER,
  taskBrowserJourneys,
} from "./scenarios/taskBrowserJourneys";
import {
  WINDOW_ADAPTER_ATTACHMENT,
  WINDOW_ADAPTER_IDENTITY,
  WINDOW_ADAPTER_LOST,
  WINDOW_ADAPTER_MARKER,
  WINDOW_ADAPTER_ORDINARY,
  WINDOW_ADAPTER_PICTURE,
  WINDOW_ADAPTER_PROJECT,
  WINDOW_ADAPTER_REPORT,
  windowTaskAdapter,
} from "./scenarios/windowTaskAdapter";
import { showCard, shownCard } from "./stack";
import {
  browserView,
  canvasReading,
  clickOnPage,
  closeSite,
  onPage,
  pageSays,
  stopTaskBrowsers,
} from "./taskBrowser";
import { focusOn } from "./windowKeys";
import { startWindowTaskIdentity } from "./windowTaskIdentity";

/**
 * INFI-68's background adapter: a task previews a sample statement on a loopback site.
 * The fixture owns both sites and the mock provider; the background and window share
 * only the disposable app scope. The kept handoff uses no credentials or external site.
 */
for (const [mode, label] of [
  ["native", "the background drives the window's original POST popup and never reloads its form"],
  ["ordinary", "a split-browser open outside the fixture stays hidden and admits a blank popup"],
  ["old", "a local window speaking the older wire shape keeps the exact trial address hidden"],
  ["identity", "the first HTTPS request for the sign-in fixture uses Electron identity"],
  ["kept", "a sign-in at the exact trial address still moves to the hidden kept profile"],
  ["lost", "window-program loss ends a pending navigation without repeating it"],
] as const)
  test(label, async () => {
    test.setTimeout(180_000);
    const userDataDir = scratchDir("infinitary-window-task-page-adapter-");
    let identity: Awaited<ReturnType<typeof startWindowTaskIdentity>> | undefined;
    const posted: { method: string | undefined; body: string }[] = [];
    const userAgents: string[] = [];
    const attachment = "month,total\nMarch,38.75\n";
    const paste = "Review the April statement";
    let downloads = 0;
    let blockedHits = 0;
    let pendingHits = 0;
    let pendingClosed = false;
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
          response.once("close", () => {
            pendingClosed = true;
          });
          break;
        case "/statement": {
          let body = "";
          for await (const chunk of request) body += String(chunk);
          posted.push({ method: request.method, body });
          response
            .writeHead(200, type)
            .end(`<!doctype html><title>Statement preview</title><h1>Statement preview</h1>
            <input type="file" id="statement-file" hidden>
            <p><button id="choose">Choose statement file</button> <output id="chosen"></output></p>
            <p><button id="notify">Ask for notifications</button> <output id="notification"></output></p>
            <p><label>Review note <input id="review-note" style="font: inherit; padding: .4em"></label></p>
            <script>
              const file = document.querySelector('#statement-file');
              document.querySelector('#choose').onclick = () => file.click();
              file.onchange = async () => { document.querySelector('#chosen').textContent = await file.files[0].text(); };
              document.querySelector('#notify').onclick = async () => {
                document.querySelector('#notification').textContent = await Notification.requestPermission();
              };
            </script>`);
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
          ${identity ? `<a href="${identity.url}">Open statement sign-in fixture</a>` : ""}
          <button onclick="window.open('', '_blank')">Open blank statement</button>
          <form method="post" action="/statement" target="_blank" rel="opener">
            <input type="hidden" name="month" value="April">
            <button type="submit">Preview statement</button>
          </form>`);
      }
    });
    await new Promise<void>((ready) => site.listen(0, "127.0.0.1", ready));
    const address = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    const provider = await startMockProvider({
      scenarios: [windowTaskAdapter, taskBrowserJourneys],
    });
    let launched: LaunchedApp | undefined;
    let other: ConnectionClient | undefined;
    try {
      if (mode === "identity") identity = await startWindowTaskIdentity();
      seedMockModelCatalog(userDataDir, mockModelsJson(provider.port));
      const command = run(
        await runEnv(userDataDir, {
          INFINITARY_WINDOW_TASK_PAGE_ADAPTER_TRIAL:
            mode === "ordinary" ? `${address}different-fixture` : address,
          INFINITARY_TASK_BROWSER_HOSTS: JSON.stringify({
            "statement-assets.example": ["127.0.0.1"],
            ...identity?.lookup,
          }),
        }),
        [],
        identity?.entry,
      );
      await command.started();
      launched = await launchApp({
        userDataDir,
        reuseMockProvider: provider,
        ...(identity ? { args: [identity.certificateSwitch] } : {}),
        env: { INFINITARY_LIVE_PAGES_TRIAL: "1" },
      });
      const { app, page } = launched;
      if (identity) {
        const listed = await page.evaluate(
          (host) => window.infinitary.browser.addPrivateSite(host),
          identity.host,
        );
        expect(listed).toMatchObject({ ok: true, sites: [identity.host] });
      }
      if (mode === "native") {
        await app.evaluate(({ app }, origin) => {
          const events: unknown[] = [];
          Reflect.set(globalThis, "statementNavigationEvents", events);
          app.on("web-contents-created", (_event, contents) => {
            contents.on("did-fail-load", (_event, code, message, url, main) => {
              if (main && url.startsWith(origin))
                events.push({ id: contents.id, code, message, url });
            });
            contents.on("did-navigate", (_event, url, status) => {
              if (url.startsWith(origin)) events.push({ id: contents.id, url, status });
            });
          });
        }, address);
        const { repoDir } = seedRepo(userDataDir);
        writeFileSync(join(repoDir, WINDOW_ADAPTER_ATTACHMENT), attachment);
        execFileSync("git", ["-C", repoDir, "add", "--", WINDOW_ADAPTER_ATTACHMENT]);
        execFileSync("git", [
          "-C",
          repoDir,
          "commit",
          "-m",
          "Add the statement attachment fixture",
        ]);
        await page.evaluate(
          ({ path, name }) => window.infinitary.repos.setup({ kind: "adopt", path, name }),
          { path: repoDir, name: WINDOW_ADAPTER_PROJECT },
        );
      }
      expect(app.process().pid).not.toBe(command.child.pid);
      if (mode === "old" || mode === "native") {
        const door = appPathsFor(userDataDir).localDoorDir;
        // The scratch door authenticates both clients. Only the older window registers as present.
        other = await connectClient({} as DeviceGrant, {
          open: () => dialLocalDoor(door),
          as: "view",
          changes: mode === "old" ? [] : [contractChange("window-task-page-program")],
        });
        if (mode === "old") await other.invoke("inf:own-window:here", []);
      }
      const suffix =
        mode === "ordinary" || mode === "old"
          ? WINDOW_ADAPTER_ORDINARY
          : mode === "lost"
            ? WINDOW_ADAPTER_LOST
            : mode === "identity"
              ? WINDOW_ADAPTER_IDENTITY
              : "";
      const project = mode === "native" ? `${WINDOW_ADAPTER_PROJECT} ` : "";
      const title =
        mode === "kept"
          ? `${TASK_BROWSER_SAVED_MARKER}${address}`
          : `${project}${WINDOW_ADAPTER_MARKER}${address}${suffix}`;
      await promptInput(page).fill(`${SPAWN_PROMPT_MARKER} ${title}`);
      await promptInput(page).press("Enter");
      const detail = (opened: Page = page) =>
        opened.evaluate(async (wanted) => {
          const task = (await window.infinitary.tasks.board()).tasks.find(
            (row) => row.title === wanted,
          );
          return task ? window.infinitary.tasks.detail(task.id) : null;
        }, title);
      if (identity) {
        const { url } = identity;
        await expect
          .poll(async () => (await detail())?.outcome ?? "", { timeout: 60_000 })
          .toContain("Statement sign-in fixture");
        await expect
          .poll(() => onPage(app, url, "document.title"))
          .toBe("Statement sign-in fixture");
        const electron = await app.evaluate(() => process.versions.electron);
        expect(identity.requests).toHaveLength(1);
        const [first] = identity.requests;
        expect(first).toMatchObject({ method: "GET", host: new URL(identity.url).host });
        expect(first?.agent).toContain(`Electron/${electron}`);
        expect(userAgents[0]).toMatch(/Chrome\//);
        expect(userAgents[0]).not.toMatch(/Electron\//);
        const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
        if (evidence)
          writeFileSync(
            join(evidence, "window-adapter-first-identity.txt"),
            `${JSON.stringify({ ordinary: userAgents[0], signIn: first }, null, 2)}\n`,
          );
        await stopTaskBrowsers(page);
        return;
      }
      if (mode === "kept") {
        await expect.poll(() => onPage(app, address, "document.title")).toBe("Monthly statement");
        await showCard(page, MOCK_SAVED_CARD_TITLE);
        await shownCard(page, MOCK_SAVED_CARD_TITLE)
          .getByRole("button", { name: MOCK_SAVED_ACTION })
          .click();
        await expect
          .poll(async () => (await detail())?.browser)
          .toMatchObject({
            state: "open",
            control: "captain",
            kept: true,
            url: address,
          });
        await expect.poll(() => onPage(app, address, "document.title")).toBeNull();
        await stopTaskBrowsers(page);
        return;
      }
      if (mode === "lost") {
        await expect.poll(() => pendingHits, { timeout: 60_000 }).toBe(1);
        // Evaluating the document during the held navigation waits for the response we intend to cancel.
        const windowOwnsPage = await app.evaluate(
          ({ webContents }, url) =>
            webContents.getAllWebContents().some((contents) => contents.getURL() === url),
          address,
        );
        expect(windowOwnsPage).toBe(true);
        const child = app.process();
        const exited = once(child, "exit");
        expect(child.kill("SIGKILL")).toBe(true);
        await exited;
        await expect.poll(() => pendingClosed, { timeout: 15_000 }).toBe(true);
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
      if (mode === "ordinary" || mode === "old") {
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
        if (other)
          expect(other.lives.map((frame) => frame.channel)).not.toContain(LIVE_PAGE_PROGRAM);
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
      const statement = `${address}statement`;
      // A published URL can precede the native document finishing its load.
      await expect
        .poll(() =>
          app.evaluate(({ webContents }, url) => {
            const popup = webContents.getAllWebContents().find((page) => page.getURL() === url);
            return !!popup && !popup.isLoadingMainFrame();
          }, statement),
        )
        .toBe(true);
      const openerReading = (await onPage(
        app,
        statement,
        `(() => {
        const facts = { ready: document.readyState, origin: location.origin, hasOpener: !!window.opener };
        try { return { ...facts, title: window.opener?.document.title }; }
        catch (error) { return { ...facts, error: String(error) }; }
      })()`,
      )) as { title?: string; error?: string };
      const navigations = await app.evaluate(() =>
        Reflect.get(globalThis, "statementNavigationEvents"),
      );
      await test.info().attach("first-opener-read", {
        body: JSON.stringify({ openerReading, navigations, posted }),
        contentType: "application/json",
      });
      expect(openerReading, JSON.stringify(openerReading)).toHaveProperty(
        "title",
        "Monthly statement",
      );
      const opener = openerReading.title;
      expect(other?.lives.map((frame) => frame.channel)).not.toContain(LIVE_PAGE_PROGRAM);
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
      expect(outcome).toContain(`Attached "${WINDOW_ADAPTER_ATTACHMENT}"`);
      const attached = () =>
        onPage(app, statement, "document.getElementById('chosen').textContent");
      await expect.poll(attached).toBe(attachment);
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
      const view = browserView(page, watched.id);
      const bar = view.locator("[data-browser-chrome]");
      await bar.getByRole("button", { name: TAKE_CONTROL_LABEL }).click();
      await expect(view).toHaveAttribute("data-browser-state", "captain");
      await clickOnPage(app, page, watched.id, statement, "notify");
      const ask = view.locator('[data-browser-ask="notifications"]');
      await ask.getByRole("button", { name: ALLOW_ONCE_LABEL }).click();
      await expect.poll(() => pageSays(app, statement, "notification")).toBe("granted");
      await expect(ask).toHaveCount(0);
      await clickOnPage(app, page, watched.id, statement, "review-note");
      await expect
        .poll(() => onPage(app, statement, "document.activeElement?.id"))
        .toBe("review-note");
      const canvasInput = view.locator("[data-browser-page]");
      await focusOn(canvasInput);
      await takeTurn(page, async () => {
        // A runner's clipboard may not produce a paste event. Supply the fixture's words
        // between the real key press and release, without reading or writing that clipboard.
        await canvasInput.evaluate((node) => {
          node.addEventListener(
            "keydown",
            function preventHostPaste(event) {
              if (
                !(event instanceof KeyboardEvent) ||
                event.key !== "v" ||
                !(event.ctrlKey || event.metaKey)
              )
                return;
              event.preventDefault();
              node.removeEventListener("keydown", preventHostPaste, true);
            },
            true,
          );
        });
        await page.keyboard.down("ControlOrMeta");
        try {
          await page.keyboard.down("v");
          try {
            await canvasInput.evaluate((node, words) => {
              const clipboardData = new DataTransfer();
              clipboardData.setData("text/plain", words);
              node.dispatchEvent(
                new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
              );
            }, paste);
          } finally {
            await page.keyboard.up("v");
          }
        } finally {
          await page.keyboard.up("ControlOrMeta");
        }
      });
      const note = () => onPage(app, statement, "document.getElementById('review-note').value");
      await expect.poll(note).toBe(paste);
      await bar.getByRole("button", { name: RETURN_CONTROL_LABEL }).click();
      await expect(view).not.toHaveAttribute("data-browser-state", "captain");
      await expect.poll(() => onPage(app, statement, "Notification.permission")).toBe("denied");
      const effects = {
        attachment: await attached(),
        note: await note(),
        notification: await pageSays(app, statement, "notification"),
        permissionAfterReturn: await onPage(app, statement, "Notification.permission"),
      };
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
          `${outcome}\n\n${JSON.stringify({ opener, posted, downloads, blockedHits, watch, permission, userAgents, effects }, null, 2)}\n`,
        );
      }
    } finally {
      await other?.close();
      await launched?.close();
      endCommands();
      await Promise.all([
        provider.close(),
        closeSite(site),
        closeSite(unrelated),
        identity?.close(),
      ]);
    }
  });
