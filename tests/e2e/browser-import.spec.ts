import { execFileSync } from "node:child_process";
import { createDecipheriv } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { RETURN_CONTROL_LABEL, TAKE_CONTROL_LABEL } from "@shared/taskBrowser";
import type { TaskDetail } from "@shared/tasks";
import { IMPORT_READER_SERVICE } from "../../src/core/browser/importReaders";
import {
  CHROME_BOOKMARKS,
  PLANTED_CARD,
  PLANTED_PASSWORD,
  safariExportZip,
} from "../helpers/browserExports";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { expandDock, expectRecordBody, pressRow, recordCard, taskFact } from "./rails";
import {
  MOCK_TAKE_REFUSED_REPORT,
  TASK_BROWSER_TAKE_MARKER,
  taskBrowserJourneys,
} from "./scenarios/taskBrowserJourneys";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { settingsSection } from "./settings";
import { SHOWN_ENTRY } from "./stack";
import { browserView, filesHolding, pageSays } from "./taskBrowser";
import { focusOn, pressKey, runFromSearch, typeInto } from "./windowKeys";

/**
 * Import from another browser (docs/task-browser.md, "Imported bookmarks and
 * history"), the captain's approved plan for the guided import: in Settings,
 * General, the captain names the browser, sees honestly which categories it
 * can bring, chooses its export file, reads a preview with nothing ticked,
 * ticks what to import and imports it; a file that is not an export says why
 * and writes nothing; Cancel while the file is still being read, and Cancel
 * at the preview, write nothing; an import of entries already kept adds
 * none; a failed save says so and Try again imports once; Remove takes away
 * only what no other import holds and Remove all empties the store; and a
 * browser the captain drives here suggests the imported entries as they
 * type, picked by the arrow keys and Enter, and drops them the moment the
 * browser turns read-only. The flow runs by Tab, the arrow keys, Space and
 * Enter from where each step leaves the keys. The captain's choice to keep
 * imports where only the app reads them: the store is sealed with a key the
 * Mac's Keychain keeps for the app alone and reopens after a relaunch; with
 * no such key, or on a home that answers the import to any program of the
 * person as it answers the window, the import is held and hands out nothing.
 *
 * Data: disposable export files this journey writes to a scratch folder: a
 * Chrome bookmarks file whose one tide-table bookmark points at a page this
 * journey serves on this Mac, a Safari export ZIP holding bookmarks,
 * history, a planted password, a planted payment card and an extension, a
 * named pipe nothing writes to, so a read of it stays underway until
 * Cancel, and a file of random bytes. The Keychain item is the Secrets
 * harness's disposable custody; the system's file chooser is stood in for by
 * the path it answers. Completion signals: the section's typed hooks and
 * words, where the keys are, the reader process in the app's process list,
 * the store file under the app home opened with the custody's key, a search
 * of every file the app home holds for the planted password and card and
 * for an imported address, and the page the suggestion opened.
 */

const TIDE_TITLE = "Quay tide tables";

/** The store file under the app home (`paths.browserImportsFile`). */
const storeOf = (userDataDir: string): string =>
  join(userDataDir, "browser-imports", "imports.json");

type Stored = {
  batches: { id: string }[];
  entries: { kind: string; url: string; batches: string[] }[];
};

/** The import key the disposable Keychain item holds, as the app made it on the first import. */
const importKey = (app: ElectronApplication): Promise<string | null> =>
  app.evaluate(
    () =>
      (globalThis as SecretsJourneyGlobal).secretsJourney.browserImportKey?.slots
        .get("root")
        ?.toString("base64") ?? null,
  );

/**
 * The store, opened as the format says: AES-256-GCM under the Keychain's key,
 * bound to "infinitary browser imports 1". Null while there is no file.
 */
async function stored(app: ElectronApplication, userDataDir: string): Promise<Stored | null> {
  if (!existsSync(storeOf(userDataDir))) return null;
  const sealed = JSON.parse(readFileSync(storeOf(userDataDir), "utf8")) as {
    sealed: number;
    iv: string;
    tag: string;
    data: string;
  };
  expect(sealed.sealed).toBe(1);
  const key = await importKey(app);
  if (key === null) throw new Error("a sealed store with no key in the Keychain");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(key, "base64"),
    Buffer.from(sealed.iv, "base64"),
  );
  decipher.setAAD(Buffer.from("infinitary browser imports 1"));
  decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
  const text = Buffer.concat([
    decipher.update(Buffer.from(sealed.data, "base64")),
    decipher.final(),
  ]).toString("utf8");
  return JSON.parse(text) as Stored;
}

/** The system's file chooser, answering this path, or Cancel with none. */
async function chooserAnswers(app: ElectronApplication, path: string | null): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = (async () => ({
      canceled: chosen === null,
      filePaths: chosen === null ? [] : [chosen],
    })) as unknown as typeof dialog.showOpenDialog;
  }, path);
}

/**
 * How many reader processes the app runs now. A utility process's `serviceName`
 * option shows as the metric's `name`; the metric's own `serviceName` is Chromium's.
 */
const readers = (app: ElectronApplication): Promise<number> =>
  app.evaluate(
    ({ app: electron }, service) =>
      electron.getAppMetrics().filter((one) => one.name === service).length,
    IMPORT_READER_SERVICE,
  );

/** One key where the keys already are, as a person presses it: nothing focuses the target first. */
async function press(page: Page, key: string): Promise<void> {
  await page.keyboard.press(key);
}

/** Tab, as a person does, until `target` holds the keys; at most `most` presses. */
async function tabTo(page: Page, target: Locator, most = 6): Promise<void> {
  for (let presses = 0; presses < most; presses += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

test("browser import: preview, cancel, import, retry, removal, relaunch and suggestions, by keys", async () => {
  test.setTimeout(480_000);
  const folder = scratchDir("infinitary-browser-import-");
  const site = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!doctype html><title>${TIDE_TITLE}</title><p id="state">High water 06:12</p>`);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const siteRoot = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  const tideUrl = `${siteRoot}tides`;
  const chrome = join(folder, "bookmarks_15_12_2026.html");
  writeFileSync(
    chrome,
    CHROME_BOOKMARKS.replace(
      "</DL><p>",
      `    <DT><A HREF="${tideUrl}" ADD_DATE="1765000000">${TIDE_TITLE}</A>\n</DL><p>`,
    ),
  );
  const safari = join(folder, "Safari Export.zip");
  writeFileSync(safari, safariExportZip());
  const noise = join(folder, "notes.bin");
  writeFileSync(noise, Buffer.from(Array.from({ length: 4096 }, (_, index) => (index * 37) % 251)));
  // e2e-fixture: mutation -- A named pipe nothing writes to: its read stays underway until Cancel.
  const pipe = join(folder, "History.json");
  execFileSync("mkfifo", [pipe]);

  let launched = await launchSecrets({ browserImportKey: true, browserImportWindowOnly: true });
  try {
    let { app, page } = launched;
    const { userDataDir } = launched;
    await runFromSearch(app, page, "settings.open");
    let section = settingsSection(page, "general").locator("[data-browser-import]");
    await section.scrollIntoViewIfNeeded();
    const choose = section.locator("[data-browser-import-choose]");
    const source = (name: string) => section.locator(`[data-browser-import-source="${name}"]`);
    const support = (category: string) =>
      section.locator(`[data-browser-import-category="${category}"]`);
    const step = section.locator("[data-browser-import-step]");

    // Nothing is picked until the captain names the browser, and Choose says why it waits.
    for (const name of ["safari", "chrome", "edge", "firefox", "zen", "other"])
      await expect(source(name)).not.toBeChecked();
    await expect(choose).toHaveAttribute("aria-disabled", "true");

    // The keys arrive at the browsers once; from here on, they move only as a person moves them.
    await focusOn(source("safari"));
    await press(page, "ArrowDown");
    await expect(source("chrome")).toBeChecked();
    await expect(source("chrome")).toBeFocused();

    // Honest categories: Chrome's history has no export, cookies and extensions are not yet
    // available, and passwords are never imported; none of them can be ticked.
    await expect(support("bookmarks")).toHaveAttribute(
      "data-browser-import-support-state",
      "export",
    );
    await expect(support("history")).toHaveAttribute(
      "data-browser-import-support-state",
      "no-export",
    );
    await expect(support("history")).toContainText(
      m.settingsBrowserImportNoExport({ browser: "Chrome" }),
    );
    await expect(support("cookies")).toHaveAttribute(
      "data-browser-import-support-state",
      "not-yet",
    );
    await expect(support("cookies")).toContainText(m.settingsBrowserImportCookiesNotYet());
    await expect(support("extensions")).toHaveAttribute(
      "data-browser-import-support-state",
      "not-yet",
    );
    await expect(support("passwords")).toContainText(m.settingsBrowserImportNever());
    await expect(section.locator("input[type=checkbox]")).toHaveCount(0);

    // A file that is not an export says why and writes nothing; a cancelled chooser does nothing.
    await tabTo(page, choose);
    await chooserAnswers(app, noise);
    await press(page, "Enter");
    await expect(section.locator("[data-browser-import-error]")).toHaveText(
      m.settingsBrowserImportUnreadable(),
    );
    await expect(choose).toBeFocused();
    await chooserAnswers(app, null);
    await press(page, "Enter");
    await expect(step).toHaveAttribute("data-browser-import-step", "start");
    await expect(choose).toBeFocused();
    expect(existsSync(storeOf(userDataDir))).toBe(false);

    // Safari, and a file whose read is still underway in the reader's own process: Cancel,
    // where the reading step put the keys, ends that process and writes nothing.
    await press(page, "Shift+Tab");
    await expect(source("chrome")).toBeFocused();
    await press(page, "ArrowUp");
    await expect(source("safari")).toBeChecked();
    await expect(support("history")).toHaveAttribute("data-browser-import-support-state", "export");
    await tabTo(page, choose);
    await chooserAnswers(app, pipe);
    await press(page, "Enter");
    await expect(step).toHaveAttribute("data-browser-import-step", "reading");
    await expect.poll(() => readers(app)).toBe(1);
    await expect(section.locator("[data-browser-import-cancel]")).toBeFocused();
    await press(page, "Enter");
    await expect(step).toHaveAttribute("data-browser-import-step", "start");
    await expect(choose).toBeFocused();
    await expect.poll(() => readers(app)).toBe(0);
    await expect(section.locator("[data-browser-import-error]")).toHaveCount(0);
    expect(existsSync(storeOf(userDataDir))).toBe(false);

    // The Safari export: a preview with nothing ticked, extensions not yet, passwords and cards
    // never read; Import stays off until a tick.
    await chooserAnswers(app, safari);
    await press(page, "Enter");
    const preview = section.locator('[data-browser-import-step="preview"]');
    await expect(preview).toBeVisible();
    const tick = (category: string) => preview.locator(`[data-browser-import-tick="${category}"]`);
    await expect(tick("bookmarks")).toBeFocused();
    await expect(tick("bookmarks")).not.toBeChecked();
    await expect(tick("history")).not.toBeChecked();
    await expect(preview.locator('[data-browser-import-counts="bookmarks"]')).toHaveText(
      m.settingsBrowserImportNew({ count: 3 }),
    );
    await expect(preview.locator('[data-browser-import-counts="history"]')).toHaveText(
      `${m.settingsBrowserImportNew({ count: 4 })} · ${m.settingsBrowserImportSkipped({ count: 1 })}`,
    );
    await expect(preview.locator('[data-browser-import-not-yet="extensions"]')).toBeVisible();
    await expect(preview.locator("[data-browser-import-never-imported]")).toHaveText(
      m.settingsBrowserImportNeverImported(),
    );
    const importButton = preview.locator("[data-browser-import-import]");
    await expect(importButton).toHaveAttribute("aria-disabled", "true");

    // Cancel at the preview writes nothing and returns to the start.
    await tabTo(page, preview.locator("[data-browser-import-cancel]"));
    await press(page, "Enter");
    await expect(choose).toBeFocused();
    expect(existsSync(storeOf(userDataDir))).toBe(false);

    // Again, ticking both by keys, and Import.
    await press(page, "Enter");
    await expect(tick("bookmarks")).toBeFocused();
    await press(page, "Space");
    await press(page, "Tab");
    await expect(tick("history")).toBeFocused();
    await press(page, "Space");
    await expect(importButton).not.toHaveAttribute("aria-disabled", "true");
    await tabTo(page, importButton);
    await press(page, "Enter");
    const done = section.locator('[data-browser-import-step="done"]');
    await expect(done.locator('[data-browser-import-result="bookmarks"]')).toContainText(
      m.settingsBrowserImportAdded({ count: 3 }),
    );
    await expect(done.locator('[data-browser-import-result="history"]')).toContainText(
      m.settingsBrowserImportAdded({ count: 4 }),
    );
    expect((await stored(app, userDataDir))?.entries).toHaveLength(7);
    // The store is sealed: neither the planted password, the card number nor an imported
    // address is in any file the app keeps.
    expect(filesHolding(userDataDir, PLANTED_PASSWORD)).toEqual([]);
    expect(filesHolding(userDataDir, PLANTED_CARD)).toEqual([]);
    const someAddress = (await stored(app, userDataDir))?.entries[0]?.url ?? "";
    expect(someAddress).not.toBe("");
    expect(filesHolding(userDataDir, someAddress)).toEqual([]);
    await expect(done.locator("[data-browser-import-finish]")).toBeFocused();
    await press(page, "Enter");
    await expect(choose).toBeFocused();
    await expect(section.locator("[data-browser-import-batch]")).toHaveCount(1);

    // The Chrome bookmarks, then a failed save: it says so, writes nothing, and Try again
    // imports them once.
    await press(page, "Shift+Tab");
    await expect(source("safari")).toBeFocused();
    await press(page, "ArrowDown");
    await expect(source("chrome")).toBeChecked();
    await tabTo(page, choose);
    await chooserAnswers(app, chrome);
    await press(page, "Enter");
    await expect(preview).toBeVisible();
    await expect(tick("bookmarks")).toBeFocused();
    await press(page, "Space");
    const before = readFileSync(storeOf(userDataDir), "utf8");
    // e2e-fixture: mutation -- Prove a save the folder refuses keeps nothing and Try again imports once.
    chmodSync(join(userDataDir, "browser-imports"), 0o500);
    try {
      await tabTo(page, importButton);
      await press(page, "Enter");
      await expect(preview.locator("[data-browser-import-error]")).toHaveText(
        m.settingsBrowserImportSaveFailed(),
      );
      await expect(importButton).toHaveAccessibleName(m.settingsBrowserImportTryAgain());
      expect(readFileSync(storeOf(userDataDir), "utf8")).toBe(before);
    } finally {
      // e2e-fixture: mutation -- Give the store its folder back for Try again.
      chmodSync(join(userDataDir, "browser-imports"), 0o700);
    }
    await tabTo(page, importButton);
    await press(page, "Enter");
    await expect(done.locator('[data-browser-import-result="bookmarks"]')).toContainText(
      m.settingsBrowserImportAdded({ count: 5 }),
    );
    expect((await stored(app, userDataDir))?.entries).toHaveLength(12);
    await expect(done.locator("[data-browser-import-finish]")).toBeFocused();
    await press(page, "Enter");

    // The same file again adds nothing: every entry is already here.
    await expect(choose).toBeFocused();
    await chooserAnswers(app, chrome);
    await press(page, "Enter");
    await expect(preview.locator('[data-browser-import-counts="bookmarks"]')).toHaveText(
      `${m.settingsBrowserImportNew({ count: 0 })} · ${m.settingsBrowserImportAlready({ count: 5 })} · ${m.settingsBrowserImportSkipped({ count: 1 })}`,
    );
    await expect(tick("bookmarks")).toBeFocused();
    await press(page, "Space");
    await tabTo(page, importButton);
    await press(page, "Enter");
    await expect(done.locator('[data-browser-import-result="bookmarks"]')).toContainText(
      m.settingsBrowserImportAdded({ count: 0 }),
    );
    await expect(done.locator("[data-browser-import-finish]")).toBeFocused();
    await press(page, "Enter");
    const kept = await stored(app, userDataDir);
    expect(kept?.entries).toHaveLength(12);
    expect(new Set(kept?.entries.map((entry) => `${entry.kind} ${entry.url}`)).size).toBe(12);
    const batches = section.locator("[data-browser-import-batch]");
    await expect(batches).toHaveCount(3);

    // Remove the first Chrome import, a Tab stop after the flow: the second still holds its
    // bookmarks, so they stay.
    const firstChrome = kept?.batches[1]?.id ?? "";
    await expect(choose).toBeFocused();
    await tabTo(page, section.locator(`[data-browser-import-remove="${firstChrome}"]`));
    await press(page, "Enter");
    await expect(batches).toHaveCount(2);
    const left = await stored(app, userDataDir);
    expect(left?.entries).toHaveLength(12);
    expect(left?.entries.find((entry) => entry.url === tideUrl)?.batches).toEqual([
      kept?.batches[2]?.id,
    ]);

    // Quit, and start again on the same data folder with the key the Keychain kept, but on a
    // home that answers the import to any program of the person as it answers the window, as
    // every app does today: the import is held before the key is asked, Settings lists nothing,
    // nothing is suggested, no export is read, and the sealed file stays as it was.
    const key = Buffer.from((await importKey(app)) ?? "", "base64");
    expect(key).toHaveLength(32);
    const sealedBytes = readFileSync(storeOf(userDataDir), "utf8");
    await launched.close();
    launched = await launchSecrets({ userDataDir, browserImportKey: key });
    ({ app, page } = launched);
    await runFromSearch(app, page, "settings.open");
    section = settingsSection(page, "general").locator("[data-browser-import]");
    await section.scrollIntoViewIfNeeded();
    const held = section.locator("[data-browser-import-held]");
    await expect(held).toHaveAttribute("data-browser-import-held", "shared");
    await expect(held).toHaveText(m.settingsBrowserImportHeldShared());
    // Held, the section says nothing that describes an import it cannot do.
    await expect(section.locator("[data-browser-import-lead]")).toHaveCount(0);
    await expect(section.locator("[data-browser-import-source]")).toHaveCount(0);
    await expect(section.locator("[data-browser-import-batch]")).toHaveCount(0);
    expect(await page.evaluate(() => window.infinitary.browser.imports.list())).toEqual({
      available: true,
      held: "shared",
      batches: [],
    });
    expect(await page.evaluate(() => window.infinitary.browser.imports.suggest("tide"))).toEqual(
      [],
    );
    expect(
      await page.evaluate(
        (path) =>
          window.infinitary.browser.imports.preview({ id: "shared", source: "safari", path }),
        safari,
      ),
    ).toEqual({ ok: false, reason: "held" });
    expect(await readers(app)).toBe(0);
    expect(readFileSync(storeOf(userDataDir), "utf8")).toBe(sealedBytes);
    await launched.close();

    // Start again with the same key on a home that answers the window alone: the two imports
    // the first run kept are listed again from the sealed file.
    launched = await launchSecrets({
      userDataDir,
      browserImportKey: key,
      browserImportWindowOnly: true,
      scenarios: [taskBrowserJourneys],
    });
    ({ app, page } = launched);
    await runFromSearch(app, page, "settings.open");
    section = settingsSection(page, "general").locator("[data-browser-import]");
    await section.scrollIntoViewIfNeeded();
    await expect(section.locator("[data-browser-import-batch]")).toHaveCount(2);
    await expect(section.locator("[data-browser-import-held]")).toHaveCount(0);
    await expect(section.locator("[data-browser-import-lead]")).toHaveText(
      m.settingsBrowserImportLead(),
    );

    // A browser the captain opens here suggests the tide-table bookmark; the arrow keys and
    // Enter open it, and Escape closes the list before it hands the keys back.
    await page.keyboard.press("Escape");
    await runFromSearch(app, page, "browser.open");
    const view = page.locator(`${SHOWN_ENTRY} [data-task-browser]`);
    await expect(view).toHaveAttribute("data-browser-state", "captain");
    const field = view.getByRole("textbox", { name: m.cardBrowserAddress(), exact: true });
    await typeInto(field, "tid");
    const list = view.getByRole("listbox", { name: m.cardBrowserSuggestions() });
    await expect(list.getByRole("option").first()).toContainText(TIDE_TITLE);
    // Each time a list leaves or arrives, in order: the list shown for "tid" goes the moment the
    // query changes, before the answer for "tide" arrives, and never stands for the new query.
    await view.evaluate((node) => {
      const seen: string[] = [];
      (window as unknown as { suggestionLists: string[] }).suggestionLists = seen;
      const isList = (one: Node) =>
        one instanceof Element &&
        (one.matches("[data-browser-suggestions]") ||
          one.querySelector("[data-browser-suggestions]") !== null);
      new MutationObserver((changes) => {
        for (const change of changes) {
          for (const gone of change.removedNodes) if (isList(gone)) seen.push("gone");
          for (const came of change.addedNodes) if (isList(came)) seen.push("shown");
        }
      }).observe(node, { childList: true, subtree: true });
    });
    await typeInto(field, "e");
    await expect(list.getByRole("option")).toHaveCount(1);
    await expect(list.getByRole("option")).toContainText(TIDE_TITLE);
    expect(
      await page.evaluate(
        () => (window as unknown as { suggestionLists: string[] }).suggestionLists,
      ),
    ).toEqual(["gone", "shown"]);
    await press(page, "Escape");
    await expect(list).toHaveCount(0);
    await expect(field).toBeFocused();
    await typeInto(field, "s");
    await expect(list.getByRole("option")).toHaveCount(1);
    await press(page, "ArrowDown");
    await expect(list.getByRole("option")).toHaveAttribute("aria-selected", "true");
    await press(page, "Enter");
    await expect.poll(() => pageSays(app, tideUrl, "state")).toBe("High water 06:12");
    await pressKey(view.getByRole("button", { name: m.cardBrowserLaunchClose() }), "Enter");
    await expect(view).toHaveCount(0);

    // A task's browser the captain took suggests the same; once control goes back to its
    // crewmate the field is read-only, and the list goes with it while the keys stay there.
    const title = `${TASK_BROWSER_TAKE_MARKER}${siteRoot} open`;
    const detail = async (): Promise<TaskDetail | null> =>
      page.evaluate(async (wanted) => {
        const row = (await window.infinitary.tasks.board()).tasks.find(
          (task) => task.title === wanted,
        );
        return row ? ((await window.infinitary.tasks.detail(row.id)) as TaskDetail) : null;
      }, title);
    await promptInput(page).fill(`${SPAWN_PROMPT_MARKER} ${title}`);
    await promptInput(page).press("Enter");
    await expect
      .poll(async () => (await detail().catch(() => null))?.browser, { timeout: 60_000 })
      .toMatchObject({ state: "open" });
    const task = (await detail()) as TaskDetail;
    await expandDock(page, "now");
    await pressRow(page, task.key);
    await expectRecordBody(page);
    await taskFact(recordCard(page), "browser").locator("[data-browser-open]").click();
    const taskView = browserView(page, task.id);
    const taskField = taskView.getByRole("textbox", { name: m.cardBrowserAddress() });
    await expect(taskView).toHaveAttribute("data-browser-state", "watching", { timeout: 30_000 });
    await expect(taskField).toHaveAttribute("readonly", "");
    await pressKey(taskView.getByRole("button", { name: TAKE_CONTROL_LABEL }), "Enter");
    await expect(taskView).toHaveAttribute("data-browser-state", "captain", { timeout: 30_000 });
    await expect
      .poll(async () => (await detail())?.outcome ?? "", { timeout: 60_000 })
      .toContain(MOCK_TAKE_REFUSED_REPORT);
    await focusOn(taskField);
    await typeInto(taskField, "tide");
    const taskList = taskView.getByRole("listbox", { name: m.cardBrowserSuggestions() });
    await expect(taskList.getByRole("option")).toHaveCount(1);
    // Return control as the browser.control command presses it, a press that leaves the keys
    // in the field: only the field turning read-only can take the list away.
    await taskView.getByRole("button", { name: RETURN_CONTROL_LABEL }).evaluate((button) => {
      (button as HTMLButtonElement).click();
    });
    await expect
      .poll(() =>
        taskView.evaluate((node) => {
          const input = node.querySelector<HTMLInputElement>("[data-browser-address] input");
          return {
            state: node.getAttribute("data-browser-state"),
            readOnly: input?.readOnly,
            focused: input !== null && input === document.activeElement,
            listed: node.querySelectorAll("[data-browser-suggestions]").length,
          };
        }),
      )
      .toEqual({ state: "watching", readOnly: true, focused: true, listed: 0 });

    // Remove all empties the store, and nothing is suggested any more.
    await page.keyboard.press("Escape");
    await runFromSearch(app, page, "settings.open");
    await pressKey(section.locator("[data-browser-import-remove-all]"), "Enter");
    await expect(section.locator("[data-browser-import-list]")).toHaveCount(0);
    expect(existsSync(storeOf(userDataDir))).toBe(false);
    expect(await page.evaluate(() => window.infinitary.browser.imports.suggest("tide"))).toEqual(
      [],
    );
  } finally {
    await launched.close();
    site.close();
  }
});

// The captain's choice to hold the import wherever the crew could read what it keeps: with no
// Keychain key for the app alone, Settings says the import is held and why, and the app reads
// no export and writes no store.
test("browser import is held with no key only the app reads", async () => {
  test.setTimeout(120_000);
  const folder = scratchDir("infinitary-browser-import-held-");
  const safari = join(folder, "Safari Export.zip");
  writeFileSync(safari, safariExportZip());
  const launched = await launchApp();
  try {
    const { app, page, userDataDir } = launched;
    await runFromSearch(app, page, "settings.open");
    const section = settingsSection(page, "general").locator("[data-browser-import]");
    await section.scrollIntoViewIfNeeded();
    const held = section.locator("[data-browser-import-held]");
    await expect(held).toHaveAttribute("data-browser-import-held", "no-key");
    await expect(held).toHaveText(m.settingsBrowserImportHeldNoKey());
    await expect(section.locator("[data-browser-import-lead]")).toHaveCount(0);
    await expect(section.locator("[data-browser-import-source]")).toHaveCount(0);
    await expect(section.locator("[data-browser-import-choose]")).toHaveCount(0);
    const answer = await page.evaluate(
      (path) =>
        window.infinitary.browser.imports.preview({ id: "held-preview", source: "safari", path }),
      safari,
    );
    expect(answer).toEqual({ ok: false, reason: "held" });
    expect(await readers(app)).toBe(0);
    expect(existsSync(storeOf(userDataDir))).toBe(false);
  } finally {
    await launched.close();
  }
});
