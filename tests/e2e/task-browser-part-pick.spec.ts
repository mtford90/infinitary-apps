import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { TaskDetail } from "@shared/tasks";
import react from "@vitejs/plugin-react";
import { createServer, type ViteDevServer } from "vite";
import { KEY_HIDDEN } from "../../src/core/keyFormats";
import {
  ANNOTATE,
  MARKED_PICTURES_LINE,
  NOTE_COMMENT_LABEL,
  POINTED_AT,
  queuedNotesWords,
} from "../../src/shared/cardNotes";
import * as m from "../../src/shared/i18n/messages.generated";
import { REDACTED } from "../../src/shared/pageElement";
import { HIDE_RECORD_LABEL } from "../../src/shared/recordDrop";
import {
  RETURN_CONTROL_LABEL,
  TAKE_CONTROL_LABEL,
  TASK_BROWSER_PLACES_MAX,
} from "../../src/shared/taskBrowser";
import { scratchDir } from "../helpers/scratchDirs";
import { crewComposer } from "./crewmateTab";
import { type LaunchedApp, launchApp } from "./launch";
import { type Rect, resizeWindow } from "./layout";
import { readInMain } from "./mainProcess";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { heroShot } from "./pictures";
import { promptInput } from "./prompt";
import { providerMessages } from "./providerRequest";
import { atRest, expandDock, pressRow, recordCard, taskFact } from "./rails";
import { newestPictures } from "./scenarios/pictureRetry";
import {
  MOCK_BROWSER_BUTTON,
  MOCK_BROWSER_CARD_QUESTION,
  MOCK_BROWSER_CARD_REPORT,
  MOCK_BROWSER_CARD_TITLE,
  TASK_BROWSER_CARD_MARKER,
  TASK_BROWSER_READY_WORDS,
  TASK_BROWSER_WATCH_MARKER,
  taskBrowserJourneys,
} from "./scenarios/taskBrowserJourneys";
import { SHOWN_ENTRY, showCard, shownEntry } from "./stack";
import {
  canvasReading,
  onPage,
  pageSays,
  stopTaskBrowsers,
  browserView as view,
} from "./taskBrowser";
import { pressKey, pressWindowKey, runFromSearch, typeInto, untilFocused } from "./windowKeys";

/**
 * Point at's Part of the page (docs/task-browser.md, "Picking an element"). Intent: the approved
 * element-grab plan - the captain lights and picks parts of a task's running page by pointer
 * and by keys, several at once, and each pick sends what Orca's grab sends where it is safe,
 * with the picture cut round the marks, to the crewmate beside the page or the first mate, and
 * never a typed value, a key or an address's query.
 *
 * The page is a React development build served by Vite on this computer
 * (tests/fixtures/point-at-react), so its components and source file are React's own. The
 * crewmate is the mock provider's watch script (`taskBrowserJourneys`): it types the name into
 * the page and waits there, so its turn runs while the captain points.
 */

let launched: LaunchedApp;

test.beforeAll(async () => {
  launched = await launchApp({ withMockProvider: true, scenarios: [taskBrowserJourneys] });
});

test.afterAll(async () => {
  await launched.close();
});

// Journeys run from the working copy's root, as the other fixtures' readers assume.
const FIXTURE = resolve("tests/fixtures/point-at-react");
// Assembled so no scanner reads this file as holding a key; the page builds the same one.
const KEY = ["github", "pat", "11FIXTURE0INVENTED0NOT0A0KEY0000000"].join("_");
/** A key typed into the page's editable notes: OpenAI's format, another the app hides. */
const TYPED_KEY = ["sk", "FIXTURE0INVENTED0NOT0A0KEY"].join("-");
const TYPED = {
  name: "Sam",
  password: "hunter2-correct",
  notes: `Gate code 4471 ${TYPED_KEY}`,
  promo: "SPRING-4471",
};
const TOKEN = "tok-5f2a9c";
const TEAM_NOTE = "Make the middle plan stand out";
const CHOOSE_NOTE = "Say what choosing does";
const SEND_NOTE = "Send should say what it sends";
const NAME_NOTE = "Name needs a hint";
const FORM_NOTE = "The form is too tight";
const NOTES_NOTE = "The notes box needs a label";
const KEY_NOTE = "Copy should say it copied";
const BILLING_NOTE = "Billing opens the wrong tab";
const FIRST_MATE_NOTE = "Hide this key until asked";
const CARD_NOTE = "Send should name the plan";
const LANE_NOTE = "Send should say it is final";
const LANE_WORDS = "Look at the Send button.";
/** A title naming a secret, which a pick's HTML carries only redacted. */
const SECRET_TITLE = "Paste your api_key here";
/** Words a frame of the page's own shows in its field, which no picture may show. */
const CARD_NUMBER = "4242 4242 4242 4242";
const CREW_WORDS = "Three parts of the sign-up page.";
const SIGNED_IN_WORDS = "Two parts of the signed-in page.";
const AGAIN_NOTE = "Send needs more room";
const RECOLORED_NOTE = "Send stands out now";
const TWICE_WORDS = "The Send button, held twice as it was and once after its new color.";
const HIDDEN_KEY_NOTE = "Send sits beside a key";
const HIDDEN_KEY_WORDS = "One part of the page that shows a key.";
/** The page's own background, which its first style rule gives it. */
const PAGE_GREEN = "rgb(43, 138, 62)";
const SEATS_NOTE = "Send sits under the seats";
const SEATS_LINE_NOTE = "Name sits over this line";
const SEATS_WORDS = "One part of the page of seats.";
/** A button's color no other part of the page shows. */
const LATE_COLOR = [214, 40, 160];

const DEVELOPMENT = JSON.stringify("development");

/** The Vite dev server for the fixture, which answers `/ready` with the words once the journey lets the crewmate go on. */
async function servedReactPage(
  ready: () => boolean,
): Promise<{ url: string; server: ViteDevServer }> {
  const server = await createServer({
    root: FIXTURE,
    configFile: false,
    cacheDir: scratchDir("infinitary-point-at-react-"),
    // Vite builds React for whatever NODE_ENV the test process holds when the page first loads,
    // and an earlier journey in the same worker can leave it "production", whose React keeps no
    // `_debugStack`, so no pick would name its source file. The page is React's development build.
    mode: "development",
    define: { "process.env.NODE_ENV": DEVELOPMENT },
    optimizeDeps: { esbuildOptions: { define: { "process.env.NODE_ENV": DEVELOPMENT } } },
    logLevel: "silent",
    clearScreen: false,
    plugins: [
      react(),
      {
        name: "ready",
        configureServer(dev) {
          dev.middlewares.use("/ready", (_request, response) => {
            response.setHeader("content-type", "text/plain");
            response.end(ready() ? TASK_BROWSER_READY_WORDS : "");
          });
        },
      },
    ],
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  });
  await server.listen();
  const address = server.httpServer?.address() as AddressInfo | null | undefined;
  if (!address) throw new Error("the fixture's server is not listening");
  const port = address.port;
  return { url: `http://127.0.0.1:${port}/`, server };
}

/**
 * A new task whose crewmate opened the fixture's page at `url` and typed the name there, as the
 * mock's watch script does, and waits on the page while the captain points. The fixture's server
 * answers at the same address for every test, so an earlier test's task of the same title, whose
 * browser it stopped, is never this one.
 */
async function watchedTask(url: string): Promise<TaskDetail> {
  const { page, app } = launched;
  await resizeWindow(app, page, { width: 1280, height: 900 });
  const title = `${TASK_BROWSER_WATCH_MARKER}${url} as ${TYPED.name}`;
  const earlier = await page.evaluate(
    async (wanted) =>
      (await window.infinitary.tasks.board()).tasks
        .filter((task) => task.title === wanted)
        .map((task) => task.id),
    title,
  );
  const detail = async (): Promise<TaskDetail | null> =>
    page.evaluate(
      async ({ wanted, earlier }) => {
        const row = (await window.infinitary.tasks.board()).tasks.find(
          (task) => task.title === wanted && !earlier.includes(task.id),
        );
        return row ? window.infinitary.tasks.detail(row.id) : null;
      },
      { wanted: title, earlier },
    );
  await promptInput(page).fill(`${SPAWN_PROMPT_MARKER} ${title}`);
  await promptInput(page).press("Enter");
  await expect
    .poll(async () => (await detail())?.browser?.state ?? "", { timeout: 60_000 })
    .toBe("open");
  await expect
    .poll(() => pageSays(app, url, "name", "value").catch(() => null), { timeout: 30_000 })
    .toBe(TYPED.name);
  return (await detail()) as TaskDetail;
}

/** The task's browser view, opened from its record, once it has drawn the page. */
async function watchedView(task: TaskDetail): Promise<Locator> {
  const { page } = launched;
  // An earlier test in this file leaves its task's browser and card shown, whose width and thread
  // fold the side panels until the stage is empty: a shown record or browser is hidden, and the
  // cards are closed.
  const entries = page.locator("[data-card-layer] [data-stage-entry]");
  await expect
    .poll(async () => {
      const hide = shownEntry(page).getByRole("button", { name: HIDE_RECORD_LABEL, exact: true });
      if ((await hide.count()) > 0) await hide.first().click();
      else
        await page.evaluate(async () => {
          for (const card of await window.infinitary.cards.list())
            await window.infinitary.cards.close(card.id);
        });
      return entries.count();
    })
    .toBe(0);
  await expandDock(page, "now");
  await pressRow(page, task.key);
  await expect(recordCard(page)).toHaveAttribute("data-task-record", task.id);
  await taskFact(recordCard(page), "browser").locator("[data-browser-open]").click();
  const browser = view(page, task.id);
  await expect(browser).toHaveAttribute("data-browser-state", "watching");
  await expect.poll(async () => (await canvasReading(page)).frames).toBeGreaterThan(0);
  return browser;
}

test("the captain picks parts of a task's React page by keys and by pointer, and the crewmate and the first mate read what each is", async () => {
  test.setTimeout(240_000);
  const { page, app } = launched;
  const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  const shoot = async (target: Locator | Page, name: string): Promise<void> => {
    if (evidence) await target.screenshot({ path: join(evidence, name) });
  };
  let ready = false;
  const { url, server } = await servedReactPage(() => ready);
  try {
    const task = await watchedTask(url);
    // The page types into its other fields, counts every key and press that reaches it, and
    // gives the middle plan an attribute a pick must leave out.
    await onPage(
      app,
      url,
      `(() => {
        document.getElementById("password").value = ${JSON.stringify(TYPED.password)};
        document.getElementById("notes").textContent = ${JSON.stringify(TYPED.notes)};
        document.getElementById("notes").setAttribute("title", ${JSON.stringify(SECRET_TITLE)});
        document.getElementById("team").setAttribute("onmouseover", "steal()");
        window.__reached = { keys: 0, presses: 0 };
        addEventListener("keydown", () => { window.__reached.keys += 1; }, true);
        addEventListener("pointerdown", () => { window.__reached.presses += 1; }, true);
      })()`,
    );
    const reached = async () =>
      (await onPage(app, url, "JSON.stringify(window.__reached)")) as string;
    const boxOnPage = async (id: string): Promise<Rect> =>
      JSON.parse(
        (await onPage(
          app,
          url,
          `JSON.stringify(document.getElementById(${JSON.stringify(id)}).getBoundingClientRect())`,
        )) as string,
      ) as Rect;

    const browser = await watchedView(task);

    const pointAt = browser.locator("[data-browser-point-at]");
    const partTool = browser.locator('[data-browser-tool="element"]');
    const layer = browser.locator("[data-browser-pointing]");
    const surface = layer.locator("[data-browser-element-surface]");
    const label = layer.locator("[data-browser-element-label]");
    const queued = browser.locator("[data-crew-notes]");
    const pop = page.getByRole("dialog", { name: new RegExp(`^${ANNOTATE} `) });
    const comment = pop.getByRole("textbox", { name: NOTE_COMMENT_LABEL });
    const crewRequests = () =>
      (launched.mockProvider?.requestBodies() ?? []).filter((body) =>
        lastSaid(body).includes(CREW_WORDS),
      );
    /** Every request to a model so far that carries these words, the crewmate's and the first mate's alike. */
    const carrying = (words: string) =>
      (launched.mockProvider?.requestBodies() ?? []).filter((body) => body.includes(words));
    /** Moves the window's pointer over the middle of a box in the page's own pixels. */
    const pointAtBox = async (box: Rect) => {
      const drawn = (await layer.boundingBox()) as Rect;
      await page.mouse.move(
        drawn.x + ((box.x + box.width / 2) * drawn.width) / 1280,
        drawn.y + ((box.y + box.height / 2) * drawn.height) / 800,
      );
    };
    /** Moves the window's pointer over a part of the page where it is now. */
    const pointAtPart = async (id: string) => pointAtBox(await boxOnPage(id));
    const picture = browser.locator("canvas[data-browser-frames]");
    const writeNote = async (words: string, count: number) => {
      await expect(pop).toBeVisible();
      await untilFocused(comment);
      await typeInto(comment, words);
      await pressKey(comment, "Enter");
      await expect(pop).toHaveCount(0);
      await expect(queued).toHaveAttribute("data-crew-notes", String(count));
    };

    await test.step("with the window's key, the keyboard reaches Part of the page, and the arrows light the middle plan, step in, across and out, and Enter writes its note", async () => {
      // The pointer rests away from the page, so the first arrow starts at the page's middle.
      await page.mouse.move(1, 1);
      await pressWindowKey(app, "A", ["meta", "shift"]);
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await expect(partTool).toBeVisible();
      // The view shows the picture the host read the page's parts on, not the streamed one it held.
      await expect(picture).toHaveAttribute("data-browser-held", "read");
      await shoot(page, "part-tools-dark.png");
      await pressKey(partTool, "Enter");
      await expect(partTool).toHaveAttribute("aria-pressed", "true");
      await expect(browser.locator("[data-browser-point-hint]")).toHaveText(m.cardNotePartHint());
      await untilFocused(layer);
      // Nothing lit yet: the first arrow lights the part at the page's middle, the middle plan.
      await page.keyboard.press("ArrowDown");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "div#team.plan");
      await expect(label).toHaveText("div#team.plan");
      await page.keyboard.press("ArrowDown");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "h2");
      await page.keyboard.press("ArrowRight");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "button");
      await page.keyboard.press("ArrowUp");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "div#team.plan");
      await page.keyboard.press("ArrowRight");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "div#enterprise.plan");
      await page.keyboard.press("ArrowLeft");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "div#team.plan");
      await shoot(page, "part-lit-dark.png");
      await page.keyboard.press("Enter");
      await expect(pop).toBeVisible();
      await expect(pop.locator("[data-note-copy-pick]")).toBeVisible();
      await expect(pop.locator("[data-note-tell-first-mate]")).toHaveText(
        m.cardNoteTellFirstMate(),
      );
      await untilFocused(comment);
      await typeInto(comment, TEAM_NOTE);
      await shoot(page, "part-note-dark.png");
      if (evidence) {
        await heroShot(app, page, {
          region: browser,
          anchors: [pop],
          name: "point-at-part-of-the-page",
        });
      }
      await pressKey(comment, "Enter");
      await expect(pop).toHaveCount(0);
      await expect(queued).toHaveAttribute("data-crew-notes", "1");
      // Point at stays on for the next pick, with the keys back on the picture.
      await expect(layer).toBeVisible();
      await untilFocused(layer);
      await page.keyboard.press("ArrowDown");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "h2");
      await page.keyboard.press("ArrowRight");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "button");
      await page.keyboard.press("Enter");
      await writeNote(CHOOSE_NOTE, 2);
    });

    await test.step("the pointer lights the part under it, an arrow steps out to the form, and a press picks the Send button, a field and the form, on the same held picture", async () => {
      await pointAtPart("send");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "button#send.primary");
      await page.keyboard.press("ArrowUp");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "form#sign-up.sign-up");
      await pointAtPart("send");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "button#send.primary");
      await surface.click({ position: await surfacePoint(surface, await boxOnPage("send")) });
      await writeNote(SEND_NOTE, 3);
      await surface.click({ position: await surfacePoint(surface, await boxOnPage("name")) });
      await writeNote(NAME_NOTE, 4);
      await pointAtPart("password");
      // An id naming a password is left out of what the part is called, as Orca leaves it out.
      await expect(layer).toHaveAttribute("data-browser-element-lit", "input");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "form#sign-up.sign-up");
      await page.keyboard.press("Enter");
      await writeNote(FORM_NOTE, 5);
      // The editable notes, picked directly by the pointer: the whole editing host lights.
      await pointAtPart("notes");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "div#notes");
      await surface.click({ position: await surfacePoint(surface, await boxOnPage("notes")) });
      await writeNote(NOTES_NOTE, 6);
      await shoot(page, "part-queued-dark.png");
      // The held picture the captain points at shows each field as the page does, words and all,
      // so a sample inside one tells a covered field from an open one.
      const shown = await shownInside(
        page,
        await Promise.all(["name", "password", "promo", "notes"].map(boxOnPage)),
      );
      expect(shown.map((field) => field.colors > 1)).toEqual([true, true, true, true]);
      // No key and no press of Point at's reached the page.
      expect(await reached()).toBe(JSON.stringify({ keys: 0, presses: 0 }));
      await leavePointAt(page, browser);
      await expect(picture).not.toHaveAttribute("data-browser-held");
    });

    await test.step("nothing leaves before the send; sent from the crewmate's box, the crewmate reads what each part is, with one picture cut round the marks", async () => {
      // No request so far carries a word of the queued notes, to the crewmate or anyone.
      for (const note of [TEAM_NOTE, CHOOSE_NOTE, SEND_NOTE, NAME_NOTE, FORM_NOTE, NOTES_NOTE])
        expect(carrying(note)).toHaveLength(0);
      const field = crewComposer(browser.locator("[data-browser-crew]"));
      await writeIn(field, CREW_WORDS);
      await pressKey(field, "Enter");
      await expect.poll(() => crewRequests().length, { timeout: 30_000 }).toBeGreaterThan(0);
      const request = crewRequests()[0] ?? "";
      const said = lastSaid(request);
      if (evidence) writeFileSync(join(evidence, "part-crewmate-request.txt"), said);
      expect(said).toContain(`${POINTED_AT}:`);
      // The middle plan: its selector, path, React components and file, styles and safe HTML.
      expect(said).toContain('element <div>, selector "div#team"');
      expect(said).toContain('path "#root > main > section[aria-label=\\"Plans\\"] > #team"');
      expect(said).toContain("React <App> <Plan>");
      expect(said).toMatch(/source "App\.jsx:\d+:\d+"/);
      expect(said).toMatch(/styles [^\n]*display: block/);
      expect(said).toContain('HTML "<div id=\\"team\\" class=\\"plan\\"><h2>Team</h2>');
      expect(said).not.toMatch(/data-plan|style=|onmouseover/);
      // The Send button, by its React component, and its role and name.
      expect(said).toContain('on button "Send"');
      expect(said).toContain("React <App> <SignUpForm> <SubmitButton>");
      // A field and the form round the fields carry no typed value, and no value the HTML set.
      expect(said).toContain('element <input>, selector "input#name"');
      expect(said).toContain('<input id=\\"promo\\" name=\\"promo\\">');
      // The editable notes, picked directly: none of its words, and its title redacted.
      expect(said).toContain('element <div>, selector "div#notes"');
      expect(said).toContain(`title=\\"${REDACTED}\\"`);
      expect(said).not.toContain("api_key");
      for (const typed of [TYPED.password, TYPED.notes, TYPED.promo, TYPED_KEY, "Gate code"])
        expect(said).not.toContain(typed);
      expect(said).not.toMatch(/value=/);
      expect(said).not.toContain(`"${TYPED.name}"`);
      // One held picture, cut round its six marks rather than the whole page.
      const pictures = newestPictures(request);
      expect(pictures).toHaveLength(1);
      // In that picture every field the page shows is covered whole, typed into or not, so the
      // words the page shows there reach no one: each one's inside is a single color.
      const picture = pictureBytes(pictures[0]);
      if (evidence) {
        mkdirSync(evidence, { recursive: true });
        writeFileSync(join(evidence, "part-crewmate-picture.png"), picture);
      }
      const inPicture = pictureMapOf(said, "input#name");
      const fields = await Promise.all(["name", "password", "promo", "notes"].map(boxOnPage));
      expect(await colorsInside(page, picture, fields.map(inPicture))).toEqual([1, 1, 1, 1]);
      // The same map lands on the page's own pixels: the Send button's words, which no cover
      // hides, show more than one color there.
      const [send = 0] = await colorsInside(page, picture, [inPicture(await boxOnPage("send"))]);
      expect(send).toBeGreaterThan(1);
      const size = pictureSize(pictures[0]);
      const frame = (await canvasReading(page)).size.split("x").map(Number);
      const wholeArea = (frame[0] ?? 0) * (frame[1] ?? 0);
      expect(wholeArea).toBeGreaterThan(0);
      expect(size.width * size.height).toBeLessThan(wholeArea);
      await expect(queued).toHaveAttribute("data-crew-notes", "0");
    });

    await test.step("once the page loads another document under the held picture, nothing there lights or is picked, and Point at again picks from the new one", async () => {
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await expect(partTool).toHaveAttribute("aria-pressed", "true");
      await pointAtPart("send");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "button#send.primary");
      const moved = `${url}?moved`;
      await onPage(app, url, `location.href = ${JSON.stringify(moved)}`);
      await expect
        .poll(() => onPage(app, moved, "document.getElementById('send')?.textContent ?? null"))
        .toBe("Send");
      // The same part is on the new document, but the picture held shows the earlier one.
      await pointAtPart("name");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "");
      await surface.click({ position: await surfacePoint(surface, await boxOnPage("send")) });
      await leavePointAt(page, browser);
      await expect(pop).toHaveCount(0);
      await expect(queued).toHaveAttribute("data-crew-notes", "0");
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await pointAtPart("send");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "button#send.primary");
      await leavePointAt(page, browser);
    });

    await test.step("once the page moves its parts under the held picture in the same document, nothing lights or is picked, and Point at again picks where they are now", async () => {
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await expect(partTool).toHaveAttribute("aria-pressed", "true");
      const held = await boxOnPage("send");
      await pointAtBox(held);
      await expect(layer).toHaveAttribute("data-browser-element-lit", "button#send.primary");
      // The form moves down the page, as it would under a banner that arrived, in one document.
      await onPage(app, url, `document.getElementById("sign-up").style.top = "130px"`);
      await expect.poll(() => boxOnPage("send")).not.toEqual(held);
      await pointAtBox({ ...held, x: held.x + 4 });
      await expect(layer).toHaveAttribute("data-browser-element-lit", "");
      await surface.click({ position: await surfacePoint(surface, held) });
      await leavePointAt(page, browser);
      await expect(pop).toHaveCount(0);
      await expect(queued).toHaveAttribute("data-crew-notes", "0");
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await pointAtPart("send");
      await expect(layer).toHaveAttribute("data-browser-element-lit", "button#send.primary");
      await leavePointAt(page, browser);
      await onPage(app, url, `document.getElementById("sign-up").style.top = ""`);
    });

    await test.step("on a page the captain held, whose address carries a token, a pick bares the address and the link and hides the key, and Copy copies those words", async () => {
      await browser.getByRole("button", { name: TAKE_CONTROL_LABEL }).click();
      // The crewmate's wait running on the page finishes first, within its 30-second bound
      // (docs/task-browser.md, "Taking control").
      await expect(browser).toHaveAttribute("data-browser-state", "captain", { timeout: 30_000 });
      await onPage(app, url, `history.replaceState(null, "", "/?access_token=${TOKEN}#state=xyz")`);
      // A frame of the page's own, between the two parts picked, holds a field with words in it,
      // which the frame's own script types.
      await onPage(
        app,
        url,
        // biome-ignore lint/plugin/e2e-frame-door: the page's frame is built here, a picture's subject, never read.
        `(() => {
          const frame = document.createElement("iframe");
          frame.id = "card-frame";
          frame.title = "Card";
          frame.style.cssText = "width: 260px; height: 60px; border: 0; background: white";
          frame.srcdoc = '<input id="card" style="font: 16px sans-serif; width: 220px">' +
            '<script>document.getElementById("card").value = ${JSON.stringify(CARD_NUMBER)};' +
            'parent.__cardTyped = true;</scr' + 'ipt>';
          document.getElementById("billing").before(frame);
        })()`,
      );
      await expect.poll(() => onPage(app, url, "window.__cardTyped === true")).toBe(true);
      await browser.getByRole("button", { name: RETURN_CONTROL_LABEL }).click();
      await expect(browser).not.toHaveAttribute("data-browser-state", "captain");
      // A private clipboard, so the journey neither reads nor changes this computer's own.
      await page.evaluate(() => {
        const writes: string[] = [];
        (window as unknown as { __copied: string[] }).__copied = writes;
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async (text: string) => void writes.push(text) },
        });
      });
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await expect(partTool).toHaveAttribute("aria-pressed", "true");
      await surface.click({ position: await surfacePoint(surface, await boxOnPage("copy-key")) });
      await writeNote(KEY_NOTE, 1);
      await surface.click({ position: await surfacePoint(surface, await boxOnPage("billing")) });
      await expect(pop).toBeVisible();
      await pop.locator("[data-note-copy-pick]").click();
      await expect(pop.locator("[data-note-copy-pick]")).toHaveText(m.cardNoteCopied());
      const copied = await page.evaluate(
        () => (window as unknown as { __copied: string[] }).__copied,
      );
      expect(copied).toHaveLength(1);
      expect(copied[0]).toContain(`href=\\"${url}billing\\"`);
      expect(copied[0]).not.toContain(TOKEN);
      // Copy keeps the note open with the keys on its button; the captain goes back to the words.
      await comment.click();
      await writeNote(BILLING_NOTE, 2);
      // The captain's held picture shows the frame's field with its words.
      const [frameShown] = await shownInside(page, [await boxOnPage("card-frame")]);
      expect(frameShown?.colors).toBeGreaterThan(1);
      await leavePointAt(page, browser);
      for (const note of [KEY_NOTE, BILLING_NOTE]) expect(carrying(note)).toHaveLength(0);
      const field = crewComposer(browser.locator("[data-browser-crew]"));
      await writeIn(field, SIGNED_IN_WORDS);
      await pressKey(field, "Enter");
      const signedIn = () =>
        (launched.mockProvider?.requestBodies() ?? []).filter((body) =>
          lastSaid(body).includes(SIGNED_IN_WORDS),
        );
      await expect.poll(() => signedIn().length, { timeout: 30_000 }).toBeGreaterThan(0);
      const said = lastSaid(signedIn()[0] ?? "");
      if (evidence) writeFileSync(join(evidence, "part-signed-in-request.txt"), said);
      expect(said).toContain(`(${url})`);
      expect(said).toContain(`on button "Copy ${KEY_HIDDEN}"`);
      expect(said).toContain(`aria-label=\\"Copy ${KEY_HIDDEN}\\"`);
      expect(said).toContain(`<a id=\\"billing\\" href=\\"${url}billing\\">`);
      for (const secret of [KEY, TOKEN, "access_token=", "state=xyz", CARD_NUMBER])
        expect(said).not.toContain(secret);
      expect(said).not.toContain(REDACTED);
      // Its one picture, cut round the two marks, covers the frame between them whole, so the
      // words in the frame's field reach no one.
      const pictures = newestPictures(signedIn()[0] ?? "");
      expect(pictures).toHaveLength(1);
      const picture = pictureBytes(pictures[0]);
      if (evidence) writeFileSync(join(evidence, "part-signed-in-picture.png"), picture);
      const inPicture = pictureMapOf(said, "button#copy-key");
      expect(await colorsInside(page, picture, [inPicture(await boxOnPage("card-frame"))])).toEqual(
        [1],
      );
    });

    await test.step("Tell your first mate puts the pick in the first mate's message box with its picture, and only the send carries it there", async () => {
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await surface.click({ position: await surfacePoint(surface, await boxOnPage("key")) });
      await expect(pop).toBeVisible();
      await untilFocused(comment);
      await typeInto(comment, FIRST_MATE_NOTE);
      await pop.locator("[data-note-tell-first-mate]").click();
      await expect(pop).toHaveCount(0);
      await expect(layer).toHaveCount(0);
      await expect(queued).toHaveAttribute("data-crew-notes", "0");
      await untilFocused(promptInput(page));
      await shoot(page, "part-first-mate-box-dark.png");
      // Staged whole in the first mate's box: the pick's words and its one picture.
      const dock = page.locator("[data-prompt-dock]");
      await expect(dock.locator("[data-voice-input-paste]")).toHaveCount(1);
      await expect(dock.locator("[data-voice-input-attachment]")).toHaveCount(1);
      expect(carrying(FIRST_MATE_NOTE)).toHaveLength(0);
      await promptInput(page).fill("Look at this part of the page.");
      await promptInput(page).press("Enter");
      const toFirstMate = () =>
        (launched.mockProvider?.requestBodies() ?? []).filter(
          (body) => body.includes(FIRST_MATE_NOTE) && !lastSaid(body).includes(CREW_WORDS),
        );
      await expect.poll(() => toFirstMate().length, { timeout: 30_000 }).toBeGreaterThan(0);
      const request = toFirstMate()[0] ?? "";
      const said = everythingSaid(request);
      if (evidence) writeFileSync(join(evidence, "part-first-mate-request.txt"), said);
      expect(said).toContain(`The captain picked this on the page in task ${task.id}'s browser:`);
      expect(said).toContain('element <p>, selector "p#key"');
      expect(said).toContain(KEY_HIDDEN);
      expect(request).not.toContain(KEY);
      // Its picture covers the key the part shows.
      const pictures = newestPictures(request);
      expect(pictures).toHaveLength(1);
      const picture = pictureBytes(pictures[0]);
      if (evidence) writeFileSync(join(evidence, "part-first-mate-picture.png"), picture);
      const inPicture = pictureMapOf(said, "p#key");
      expect(await colorsInside(page, picture, [inPicture(await boxOnPage("key"))])).toEqual([1]);
    });
  } finally {
    ready = true;
    await stopTaskBrowsers(page);
    await server.close();
  }
});

test("a part picked beside a crewmate's card waits with the card's notes and goes with its reply", async () => {
  test.setTimeout(180_000);
  const { page, app } = launched;
  const { url, server } = await servedReactPage(() => true);
  try {
    await resizeWindow(app, page, { width: 1280, height: 900 });
    const title = `${TASK_BROWSER_CARD_MARKER}${url} as ${TYPED.name}`;
    const detail = async (): Promise<TaskDetail | null> =>
      page.evaluate(async (wanted) => {
        const row = (await window.infinitary.tasks.board()).tasks.find(
          (task) => task.title === wanted,
        );
        return row ? window.infinitary.tasks.detail(row.id) : null;
      }, title);
    await promptInput(page).fill(`${SPAWN_PROMPT_MARKER} ${title}`);
    await promptInput(page).press("Enter");
    await expect
      .poll(async () => (await detail())?.outcome ?? "", { timeout: 60_000 })
      .toContain(MOCK_BROWSER_CARD_REPORT);
    const task = (await detail()) as TaskDetail;
    const card = (await page.evaluate(() => window.infinitary.cards.list())).find(
      (each) => each.title === MOCK_BROWSER_CARD_TITLE && each.taskId === task.id,
    );
    if (!card) throw new Error("the crewmate raised no card");
    await showCard(page, MOCK_BROWSER_CARD_TITLE);
    await page
      .locator(`${SHOWN_ENTRY} [data-card-attachment="browser"]`)
      .getByRole("button", { name: MOCK_BROWSER_BUTTON })
      .click();
    const browser = view(page, task.id);
    const beside = browser.locator(`[data-browser-request="${card.id}"]`);
    await expect(beside).toBeVisible();
    await expect.poll(async () => (await canvasReading(page)).frames).toBeGreaterThan(0);
    const layer = browser.locator("[data-browser-pointing]");
    const surface = layer.locator("[data-browser-element-surface]");
    const pop = page.getByRole("dialog", { name: new RegExp(`^${ANNOTATE} `) });
    const comment = pop.getByRole("textbox", { name: NOTE_COMMENT_LABEL });

    await browser.locator("[data-browser-point-at]").click();
    await expect(layer).toBeVisible();
    await atRest(page, layer);
    await browser.locator('[data-browser-tool="element"]').click();
    const send = JSON.parse(
      (await onPage(
        app,
        url,
        `JSON.stringify(document.getElementById("send").getBoundingClientRect())`,
      )) as string,
    ) as Rect;
    await surface.click({ position: await surfacePoint(surface, send) });
    await expect(pop).toBeVisible();
    await untilFocused(comment);
    await typeInto(comment, CARD_NOTE);
    await pressKey(comment, "Enter");
    await expect(pop).toHaveCount(0);
    await expect(beside).toContainText(queuedNotesWords(1));
    await leavePointAt(page, browser);
    // The draft the card keeps for every window holds the pick as its mark, its page and its id;
    // what the host read of the part stays in this window until the reply goes.
    const draft = async () =>
      (await page.evaluate(() => window.infinitary.cards.drafts?.() ?? [])).find(
        (each) => each.cardId === card.id,
      );
    await expect.poll(async () => (await draft())?.notes.length ?? 0).toBe(1);
    const kept = (await draft())?.notes[0];
    expect(kept).toMatchObject({
      comment: CARD_NOTE,
      page: { url: expect.stringContaining(url), pick: expect.any(String) },
    });
    expect(kept?.page).not.toHaveProperty("element");
    expect(kept?.page).not.toHaveProperty("under");

    const carrying = () =>
      (launched.mockProvider?.requestBodies() ?? []).filter((body) => body.includes(CARD_NOTE));
    expect(carrying()).toHaveLength(0);
    const replies = () => carrying().filter((body) => body.includes(MOCK_BROWSER_CARD_QUESTION));
    const field = beside.locator("[data-card-reply] textarea");
    await writeIn(field, MOCK_BROWSER_CARD_QUESTION);
    await field.press("Enter");
    await expect.poll(() => replies().length, { timeout: 30_000 }).toBeGreaterThan(0);
    const reply = everythingSaid(replies()[0] ?? "");
    expect(newestPictures(replies()[0] ?? "")).toHaveLength(1);
    expect(reply).toContain(`${POINTED_AT}:`);
    expect(reply).toContain('element <button>, selector "button#send"');
    expect(reply).toContain("React <App> <SignUpForm> <SubmitButton>");
    await expect(beside).not.toContainText(queuedNotesWords(1));
  } finally {
    await stopTaskBrowsers(page);
    await server.close();
  }
});

test("a part picked on the First mate lane beside the page opens again as the same note, offers Copy alone, and reaches the first mate as words naming the part with no picture", async () => {
  test.setTimeout(180_000);
  const { page, app } = launched;
  const { url, server } = await servedReactPage(() => true);
  try {
    const task = await watchedTask(url);
    const browser = await watchedView(task);
    const to = browser.locator("[data-browser-to]");
    const lane = browser.locator("[data-browser-firstmate]");
    const queued = lane.locator("[data-crew-notes]");
    const layer = browser.locator("[data-browser-pointing]");
    const surface = layer.locator("[data-browser-element-surface]");
    const pop = page.getByRole("dialog", { name: new RegExp(`^${ANNOTATE} `) });
    const comment = pop.getByRole("textbox", { name: NOTE_COMMENT_LABEL });
    const send = JSON.parse(
      (await onPage(
        app,
        url,
        `JSON.stringify(document.getElementById("send").getBoundingClientRect())`,
      )) as string,
    ) as Rect;
    await runFromSearch(app, page, "browser.to-firstmate");
    await expect(to).toHaveAttribute("data-browser-to", "firstmate");
    await expect(lane).toBeVisible();

    await browser.locator("[data-browser-point-at]").click();
    await expect(layer).toBeVisible();
    await atRest(page, layer);
    await browser.locator('[data-browser-tool="element"]').click();
    await surface.click({ position: await surfacePoint(surface, send) });
    await expect(pop).toBeVisible();
    // The note already goes to the first mate here, so Copy is its only way out of the lane.
    await expect(pop.locator("[data-note-copy-pick]")).toBeVisible();
    await expect(pop.locator("[data-note-tell-first-mate]")).toHaveCount(0);
    await untilFocused(comment);
    await typeInto(comment, LANE_NOTE);
    await pressKey(comment, "Enter");
    await expect(pop).toHaveCount(0);
    await expect(queued).toHaveAttribute("data-crew-notes", "1");
    // The same part on the same held picture is the note already written, though the lane
    // keeps no picture of it.
    await surface.click({ position: await surfacePoint(surface, send) });
    await expect(pop).toBeVisible();
    await expect(comment).toHaveValue(LANE_NOTE);
    await pressKey(comment, "Enter");
    await expect(pop).toHaveCount(0);
    await expect(queued).toHaveAttribute("data-crew-notes", "1");
    await leavePointAt(page, browser);

    expect(
      (launched.mockProvider?.requestBodies() ?? []).filter((body) => body.includes(LANE_NOTE)),
    ).toHaveLength(0);
    const heard = () =>
      (launched.mockProvider?.requestBodies() ?? []).filter((body) =>
        lastSaid(body).includes(LANE_WORDS),
      );
    const field = lane.locator("[data-firstmate-composer] textarea");
    await writeIn(field, LANE_WORDS);
    await pressKey(field, "Enter");
    await expect.poll(() => heard().length, { timeout: 30_000 }).toBeGreaterThan(0);
    const request = heard()[0] ?? "";
    const said = lastSaid(request);
    expect(said).toContain(`${POINTED_AT}:`);
    expect(said).toContain(LANE_NOTE);
    expect(said).toContain('element <button>, selector "button#send"');
    expect(said).toContain("React <App> <SignUpForm> <SubmitButton>");
    // No picture, so no mark and no place in one.
    expect(newestPictures(request)).toHaveLength(0);
    expect(said).not.toMatch(/ in the \d+×\d+ picture/);
    expect(said).not.toContain(MARKED_PICTURES_LINE);
    await expect(queued).toHaveAttribute("data-crew-notes", "0");
  } finally {
    await stopTaskBrowsers(page);
    await server.close();
  }
});

test("Point at offers a page's parts only on the picture the host read them on, a later picture's pick is its own note, and a page whose fields cannot all be covered offers no part, leaving Box and Line as they were", async () => {
  test.setTimeout(240_000);
  const { page, app } = launched;
  let ready = false;
  const { url, server } = await servedReactPage(() => ready);
  try {
    const task = await watchedTask(url);
    const browser = await watchedView(task);
    const pointAt = browser.locator("[data-browser-point-at]");
    const partTool = browser.locator('[data-browser-tool="element"]');
    const layer = browser.locator("[data-browser-pointing]");
    const surface = layer.locator("[data-browser-element-surface]");
    const queued = browser.locator("[data-crew-notes]");
    const picture = browser.locator("canvas[data-browser-frames]");
    const pop = page.getByRole("dialog", { name: new RegExp(`^${ANNOTATE} `) });
    const comment = pop.getByRole("textbox", { name: NOTE_COMMENT_LABEL });
    const boxOnPage = async (id: string): Promise<Rect> =>
      JSON.parse(
        (await onPage(
          app,
          url,
          `JSON.stringify(document.getElementById(${JSON.stringify(id)}).getBoundingClientRect())`,
        )) as string,
      ) as Rect;
    const pick = async (id: string) =>
      surface.click({ position: await surfacePoint(surface, await boxOnPage(id)) });
    const sendToCrewmate = async (words: string): Promise<string> => {
      const field = crewComposer(browser.locator("[data-browser-crew]"));
      await writeIn(field, words);
      await pressKey(field, "Enter");
      const sent = () =>
        (launched.mockProvider?.requestBodies() ?? []).filter((body) =>
          lastSaid(body).includes(words),
        );
      await expect.poll(() => sent().length, { timeout: 30_000 }).toBeGreaterThan(0);
      return sent()[0] ?? "";
    };
    /** Stands in for the window's decoding of the held picture, which it can delay or refuse. */
    const decodeHeld = (mode: "wait" | "fail" | "pass") =>
      page.evaluate((mode) => {
        type Decoding = { mode: string; asked: number; waiting: (() => void)[] };
        const own = window as unknown as {
          heldDecoding?: Decoding;
          createImageBitmap: typeof createImageBitmap;
        };
        if (!own.heldDecoding) {
          const decoding: Decoding = { mode: "pass", asked: 0, waiting: [] };
          const real = own.createImageBitmap.bind(window) as (
            ...args: unknown[]
          ) => Promise<ImageBitmap>;
          // The streamed pictures are JPEGs; only the host's held picture is a PNG.
          own.createImageBitmap = ((...args: unknown[]) => {
            const [source] = args;
            if (
              !(source instanceof Blob) ||
              source.type !== "image/png" ||
              decoding.mode === "pass"
            )
              return real(...args);
            decoding.asked += 1;
            if (decoding.mode === "fail")
              return Promise.reject(new DOMException("The picture could not be decoded"));
            return new Promise<ImageBitmap>((resolve, reject) =>
              decoding.waiting.push(() => void real(...args).then(resolve, reject)),
            );
          }) as typeof createImageBitmap;
          own.heldDecoding = decoding;
        }
        const decoding = own.heldDecoding;
        decoding.mode = mode;
        if (mode === "pass") for (const release of decoding.waiting.splice(0)) release();
        else decoding.asked = 0;
      }, mode);
    const decodesAsked = () =>
      page.evaluate(
        () => (window as unknown as { heldDecoding?: { asked: number } }).heldDecoding?.asked ?? 0,
      );

    await test.step("while the streamed picture lags behind the page, Point at shows the page the host read, and its parts are the ones there now", async () => {
      await holdFrames(app, true);
      try {
        // A button arrives on the page while no picture of it reaches the window.
        await onPage(
          app,
          url,
          `(() => {
            const late = document.createElement("button");
            late.id = "late";
            late.type = "button";
            late.textContent = "Late";
            late.style.cssText = "position: fixed; left: 400px; top: 120px; width: 300px; height: 80px; border: 0; background: rgb(${LATE_COLOR.join(", ")})";
            document.body.append(late);
          })()`,
        );
        const late = await boxOnPage("late");
        const [before] = await shownInside(page, [late]);
        expect(near(before?.mean ?? [], LATE_COLOR)).toBe(false);
        await pointAt.click();
        await expect(layer).toBeVisible();
        await atRest(page, layer);
        await expect(partTool).toBeVisible();
        await expect(picture).toHaveAttribute("data-browser-held", "read");
        const [held] = await shownInside(page, [late]);
        expect(near(held?.mean ?? [], LATE_COLOR)).toBe(true);
        await partTool.click();
        await expect(partTool).toHaveAttribute("aria-pressed", "true");
        const drawn = (await layer.boundingBox()) as Rect;
        await page.mouse.move(
          drawn.x + ((late.x + late.width / 2) * drawn.width) / 1280,
          drawn.y + ((late.y + late.height / 2) * drawn.height) / 800,
        );
        await expect(layer).toHaveAttribute("data-browser-element-lit", "button#late");
        await leavePointAt(page, browser);
      } finally {
        await holdFrames(app, false);
      }
      await onPage(app, url, `document.getElementById("late").remove()`);
    });

    await test.step("a held picture that paints late offers no part until it shows, and one that cannot paint leaves a box or a line on the streamed picture", async () => {
      await decodeHeld("wait");
      try {
        await pointAt.click();
        await expect(layer).toBeVisible();
        await expect.poll(decodesAsked).toBeGreaterThan(0);
        // The host answered with its picture and the page's parts; the picture has not painted.
        await expect(layer).toHaveAttribute("data-browser-places", "0");
        await expect(partTool).toHaveCount(0);
        await expect(layer).toHaveAttribute("data-browser-pointing", "box");
        await expect(picture).not.toHaveAttribute("data-browser-held");
        await decodeHeld("pass");
        await expect(picture).toHaveAttribute("data-browser-held", "read");
        await expect(partTool).toHaveAttribute("aria-pressed", "true");
        await expect(layer).toHaveAttribute("data-browser-pointing", "element");
        await leavePointAt(page, browser);

        await decodeHeld("fail");
        await pointAt.click();
        await expect(layer).toBeVisible();
        await atRest(page, layer);
        await expect.poll(decodesAsked).toBeGreaterThan(0);
        // The read is in: its places are offered on the streamed picture, its parts are not.
        await expect
          .poll(async () => Number(await layer.getAttribute("data-browser-places")))
          .toBeGreaterThan(0);
        await expect(partTool).toHaveCount(0);
        await expect(layer).toHaveAttribute("data-browser-pointing", "box");
        await expect(picture).not.toHaveAttribute("data-browser-held");
        // A press still marks a spot on the streamed picture.
        const drawn = (await layer.boundingBox()) as Rect;
        await page.mouse.move(drawn.x + drawn.width / 2, drawn.y + drawn.height / 2);
        await page.mouse.down();
        await page.mouse.up();
        await expect(pop).toBeVisible();
        await untilFocused(comment);
        await pressKey(comment, "Escape");
        await expect(pop).toHaveCount(0);
        await expect(queued).toHaveAttribute("data-crew-notes", "0");
        // A box's note put away ends Point at, as it always has.
        await expect(layer).toHaveCount(0);
      } finally {
        await decodeHeld("pass");
      }
    });

    await test.step("a style rule the page changes in place, which changes no element and moves no box, leaves nothing to pick on the picture held before", async () => {
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await expect(partTool).toHaveAttribute("aria-pressed", "true");
      const send = await boxOnPage("send");
      const drawn = (await layer.boundingBox()) as Rect;
      const over = (box: Rect) =>
        page.mouse.move(
          drawn.x + ((box.x + box.width / 2) * drawn.width) / 1280,
          drawn.y + ((box.y + box.height / 2) * drawn.height) / 800,
        );
      await over(send);
      await expect(layer).toHaveAttribute("data-browser-element-lit", "button#send.primary");
      await onPage(
        app,
        url,
        `document.styleSheets[0].cssRules[0].style.background = "rgb(250, 250, 200)"`,
      );
      expect(await boxOnPage("send")).toEqual(send);
      await over(await boxOnPage("name"));
      await expect(layer).toHaveAttribute("data-browser-element-lit", "");
      await over(send);
      await expect(layer).toHaveAttribute("data-browser-element-lit", "");
      await pick("send");
      await expect(pop).toHaveCount(0);
      await expect(queued).toHaveAttribute("data-crew-notes", "0");
      await leavePointAt(page, browser);
      // Held again, the page as it looks now answers.
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await over(send);
      await expect(layer).toHaveAttribute("data-browser-element-lit", "button#send.primary");
      await leavePointAt(page, browser);
      await onPage(
        app,
        url,
        `document.styleSheets[0].cssRules[0].style.background = "${PAGE_GREEN}"`,
      );
    });

    await test.step("the same part picked on a later hold of the page as it was, and on one that changed only how it looks, is a note of its own each time with its own picture", async () => {
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await expect(partTool).toHaveAttribute("aria-pressed", "true");
      await pick("send");
      await expect(pop).toBeVisible();
      await untilFocused(comment);
      await typeInto(comment, SEND_NOTE);
      await pressKey(comment, "Enter");
      await expect(queued).toHaveAttribute("data-crew-notes", "1");
      await leavePointAt(page, browser);
      // The page as it was, held again: its picture is the same, and its pick is another note.
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await pick("send");
      await expect(pop).toBeVisible();
      await untilFocused(comment);
      await expect(comment).toHaveValue("");
      await typeInto(comment, AGAIN_NOTE);
      await pressKey(comment, "Enter");
      await expect(queued).toHaveAttribute("data-crew-notes", "2");
      await leavePointAt(page, browser);
      const box = await boxOnPage("send");
      await onPage(
        app,
        url,
        `document.getElementById("send").style.background = "rgb(${LATE_COLOR.join(", ")})"`,
      );
      expect(await boxOnPage("send")).toEqual(box);
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await pick("send");
      await expect(pop).toBeVisible();
      await untilFocused(comment);
      await expect(comment).toHaveValue("");
      await typeInto(comment, RECOLORED_NOTE);
      await pressKey(comment, "Enter");
      await expect(queued).toHaveAttribute("data-crew-notes", "3");
      await leavePointAt(page, browser);
      const request = await sendToCrewmate(TWICE_WORDS);
      const said = lastSaid(request);
      expect(said).toContain(SEND_NOTE);
      expect(said).toContain(AGAIN_NOTE);
      expect(said).toContain(RECOLORED_NOTE);
      expect(newestPictures(request)).toHaveLength(3);
      await expect(queued).toHaveAttribute("data-crew-notes", "0");
      await onPage(app, url, `document.getElementById("send").style.background = ""`);
    });

    await test.step("a key the page shows in words it hides from its outline is covered in the picture a pick sends", async () => {
      const send = await boxOnPage("send");
      await onPage(
        app,
        url,
        `(() => {
          const shown = document.createElement("p");
          shown.id = "hidden-key";
          shown.setAttribute("aria-hidden", "true");
          shown.textContent = ${JSON.stringify(KEY)};
          shown.style.cssText = "position: absolute; margin: 0; font-size: 24px; left: ${Math.round(send.x)}px; top: ${Math.round(send.y + send.height + 6)}px";
          document.body.append(shown);
        })()`,
      );
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await expect(partTool).toHaveAttribute("aria-pressed", "true");
      await pick("send");
      await expect(pop).toBeVisible();
      await untilFocused(comment);
      await typeInto(comment, HIDDEN_KEY_NOTE);
      await pressKey(comment, "Enter");
      await expect(queued).toHaveAttribute("data-crew-notes", "1");
      await leavePointAt(page, browser);
      const request = await sendToCrewmate(HIDDEN_KEY_WORDS);
      const said = lastSaid(request);
      expect(said).toContain(HIDDEN_KEY_NOTE);
      const pictures = newestPictures(request);
      expect(pictures).toHaveLength(1);
      const picture = pictureBytes(pictures[0]);
      const inPicture = pictureMapOf(said, "button#send");
      // The key's words show one color; the Send button's beside them show more than one.
      const [hidden = 0, shown = 0] = await colorsInside(page, picture, [
        inPicture(await boxOnPage("hidden-key")),
        inPicture(send),
      ]);
      expect(hidden).toBe(1);
      expect(shown).toBeGreaterThan(1);
      await onPage(app, url, `document.getElementById("hidden-key").remove()`);
    });

    await test.step("on a page showing more fields than a picture's covers can hold, Part of the page is not offered, and Box and Line mark and send as they always have", async () => {
      await onPage(
        app,
        url,
        `(() => {
          const seats = document.createElement("div");
          seats.id = "seats";
          seats.style.cssText = "position: fixed; left: 340px; top: 20px; width: 600px; display: flex; flex-wrap: wrap; gap: 2px";
          for (let at = 0; at <= ${TASK_BROWSER_PLACES_MAX}; at += 1) {
            const seat = document.createElement("input");
            seat.setAttribute("aria-label", "Seat " + at);
            seat.style.cssText = "width: 10px; height: 10px; padding: 0; margin: 0; border: 0";
            seats.append(seat);
          }
          document.body.append(seats);
        })()`,
      );
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await expect
        .poll(async () => Number(await layer.getAttribute("data-browser-places")))
        .toBeGreaterThan(0);
      await expect(partTool).toHaveCount(0);
      await expect(surface).toHaveCount(0);
      await expect(layer).toHaveAttribute("data-browser-pointing", "box");
      /** Drags on the held picture from one point of the page's own pixels to another. */
      const drag = async (from: readonly [number, number], to: readonly [number, number]) => {
        const drawn = (await layer.boundingBox()) as Rect;
        const at = (x: number, y: number) =>
          [drawn.x + (x * drawn.width) / 1280, drawn.y + (y * drawn.height) / 800] as const;
        await page.mouse.move(...at(...from));
        await page.mouse.down();
        await page.mouse.move(...at(...to), { steps: 4 });
        await page.mouse.up();
      };
      // A box round Send is a mark of the captain's own: its note shows the picture it goes
      // with and offers no part's details and no Tell your first mate.
      const send = await boxOnPage("send");
      await drag([send.x - 4, send.y - 4], [send.x + send.width + 4, send.y + send.height + 4]);
      await expect(pop).toBeVisible();
      await expect(pop.locator("[data-note-page-picture]")).toHaveCount(1);
      await expect(pop.locator("[data-note-page-withheld]")).toHaveCount(0);
      await expect(pop.locator("[data-note-tell-first-mate]")).toHaveCount(0);
      await untilFocused(comment);
      await typeInto(comment, SEATS_NOTE);
      await pressKey(comment, "Enter");
      await expect(queued).toHaveAttribute("data-crew-notes", "1");
      // Queuing a mark of the captain's own ends Point at, as it always has, so a line under Name
      // is drawn on a hold of its own, where Part of the page is not offered either.
      await expect(layer).toHaveCount(0);
      await pointAt.click();
      await expect(layer).toBeVisible();
      await atRest(page, layer);
      await expect
        .poll(async () => Number(await layer.getAttribute("data-browser-places")))
        .toBeGreaterThan(0);
      await expect(partTool).toHaveCount(0);
      await browser.locator('[data-browser-tool="line"]').click();
      await expect(layer).toHaveAttribute("data-browser-pointing", "line");
      const name = await boxOnPage("name");
      await drag(
        [name.x, name.y + name.height + 4],
        [name.x + name.width, name.y + name.height + 4],
      );
      await expect(pop).toBeVisible();
      await expect(pop.locator("[data-note-tell-first-mate]")).toHaveCount(0);
      await untilFocused(comment);
      await typeInto(comment, SEATS_LINE_NOTE);
      await pressKey(comment, "Enter");
      await expect(queued).toHaveAttribute("data-crew-notes", "2");
      await expect(layer).toHaveCount(0);
      // Each goes with the picture of the hold it was marked on, and neither carries a part's
      // details.
      const request = await sendToCrewmate(SEATS_WORDS);
      const said = lastSaid(request);
      expect(said).toContain(SEATS_NOTE);
      expect(said).toContain(SEATS_LINE_NOTE);
      expect(said).not.toContain("element <");
      expect(newestPictures(request)).toHaveLength(2);
      await onPage(app, url, `document.getElementById("seats").remove()`);
    });
  } finally {
    ready = true;
    await stopTaskBrowsers(page);
    await server.close();
  }
});

/**
 * Esc ends Point at and hands the focus back to its button on the next frame, so a field typed in
 * sooner would lose its words to that move.
 */
async function leavePointAt(page: Page, browser: Locator): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(browser.locator("[data-browser-pointing]")).toHaveCount(0);
  await expect(browser.locator("[data-browser-point-at]")).toBeFocused();
}

/** The captain goes to the field and writes there; a key sends the words only once they show. */
async function writeIn(field: Locator, words: string): Promise<void> {
  await field.click();
  await untilFocused(field);
  await field.fill(words);
  await expect(field).toHaveValue(words);
}

/** The newest words the request's last user message carries. */
function lastSaid(body: string): string {
  return providerMessages(body).findLast((message) => message.role === "user")?.text ?? "";
}

/** Every message's words in a request, for words a pasted attachment carries beside the typed ones. */
function everythingSaid(body: string): string {
  return providerMessages(body)
    .map((message) => message.text)
    .join("\n");
}

/** A point of the surface over the middle of a box in the page's own pixels. */
async function surfacePoint(surface: Locator, box: Rect): Promise<{ x: number; y: number }> {
  const drawn = (await surface.boundingBox()) as Rect;
  return {
    x: ((box.x + box.width / 2) * drawn.width) / 1280,
    y: ((box.y + box.height / 2) * drawn.height) / 800,
  };
}

/**
 * Where a part's page pixels sit in the picture its note went with, read from the note's words:
 * its box there, the picture's size and its box in the page's own pixels. A box comes back as the
 * inside of what the picture shows of it, 6 pixels in from each edge, clear of the marks' frames
 * and badges: a part running past the window's edge, as the key does, shows only up to it. A box
 * the picture does not show at least 4 pixels square of is refused: a sample past the picture's
 * edge reads no pixel of the page, and one color there proves nothing.
 */
function pictureMapOf(said: string, selector: string): (box: Rect) => Rect {
  const quoted = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = said.match(
    new RegExp(
      `box (\\d+),(\\d+) (\\d+)×(\\d+) in the (\\d+)×(\\d+) picture[^\\n]*\\n\\s+element <[a-z0-9]+>, selector "${quoted}", at (\\d+),(\\d+) (\\d+)×(\\d+) in the page's own pixels`,
    ),
  );
  if (!found) throw new Error(`no note names ${selector} with its place`);
  const [
    x = 0,
    y = 0,
    width = 0,
    ,
    pictureWidth = 0,
    pictureHeight = 0,
    pageX = 0,
    pageY = 0,
    pageWidth = 1,
  ] = found.slice(1).map(Number);
  const scale = width / pageWidth;
  return (box) => {
    const left = Math.max(0, x + (box.x - pageX) * scale);
    const top = Math.max(0, y + (box.y - pageY) * scale);
    const right = Math.min(pictureWidth, x + (box.x + box.width - pageX) * scale);
    const bottom = Math.min(pictureHeight, y + (box.y + box.height - pageY) * scale);
    const inside = {
      x: Math.ceil(left) + 6,
      y: Math.ceil(top) + 6,
      width: Math.floor(right) - Math.ceil(left) - 12,
      height: Math.floor(bottom) - Math.ceil(top) - 12,
    };
    if (inside.width < 4 || inside.height < 4)
      throw new Error(
        `the ${pictureWidth}×${pictureHeight} picture does not show ${JSON.stringify(box)}`,
      );
    return inside;
  };
}

/**
 * How many colors a PNG shows inside each box, decoded by the app's own Chromium: a cover shows
 * one. A box reaching past the picture is refused, since the pixels there are no part of it.
 */
function colorsInside(page: Page, picture: Buffer, boxes: readonly Rect[]): Promise<number[]> {
  if (picture.readUInt32BE(0) !== 0x89504e47) throw new Error("the picture is not a PNG");
  return page.evaluate(
    async ({ data, boxes }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes]));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas to decode the picture");
      context.drawImage(bitmap, 0, 0);
      return boxes.map((box) => {
        if (
          box.x < 0 ||
          box.y < 0 ||
          box.width < 1 ||
          box.height < 1 ||
          box.x + box.width > bitmap.width ||
          box.y + box.height > bitmap.height
        )
          throw new Error(
            `${JSON.stringify(box)} reaches past the ${bitmap.width}×${bitmap.height} picture`,
          );
        const pixels = context.getImageData(box.x, box.y, box.width, box.height).data;
        const seen = new Set<string>();
        for (let at = 0; at < pixels.length; at += 4)
          seen.add(`${pixels[at]},${pixels[at + 1]},${pixels[at + 2]}`);
        return seen.size;
      });
    },
    { data: picture.toString("base64"), boxes },
  );
}

/**
 * What the view's picture shows inside each box of the page's own pixels, 6 pixels in from each
 * edge: how many colors and their mean. It reads the canvas the captain sees, which while Point
 * at holds is the picture the host read the page's parts on.
 */
function shownInside(
  page: Page,
  boxes: readonly Rect[],
): Promise<{ colors: number; mean: number[] }[]> {
  return page.evaluate(
    ({ selector, boxes }) => {
      const canvas = document.querySelector<HTMLCanvasElement>(selector);
      const context = canvas?.getContext("2d");
      if (!canvas || !context) throw new Error("No view picture to read");
      // The page lays out at 1280 by 800; the canvas holds its picture at the picture's own size.
      const x = canvas.width / 1280;
      const y = canvas.height / 800;
      return boxes.map((box) => {
        const left = Math.ceil(box.x * x) + 6;
        const top = Math.ceil(box.y * y) + 6;
        const width = Math.floor((box.x + box.width) * x) - left - 6;
        const height = Math.floor((box.y + box.height) * y) - top - 6;
        if (width < 4 || height < 4 || left + width > canvas.width || top + height > canvas.height)
          throw new Error(
            `${JSON.stringify(box)} is not inside the ${canvas.width}×${canvas.height} view picture`,
          );
        const pixels = context.getImageData(left, top, width, height).data;
        const seen = new Set<string>();
        const sum: [number, number, number] = [0, 0, 0];
        for (let at = 0; at < pixels.length; at += 4) {
          seen.add(`${pixels[at]},${pixels[at + 1]},${pixels[at + 2]}`);
          sum[0] += pixels[at] ?? 0;
          sum[1] += pixels[at + 1] ?? 0;
          sum[2] += pixels[at + 2] ?? 0;
        }
        const count = pixels.length / 4;
        return { colors: seen.size, mean: sum.map((total) => Math.round(total / count)) };
      });
    },
    { selector: `${SHOWN_ENTRY} [data-browser-canvas]`, boxes },
  );
}

/** Whether a mean color is within a few levels of another in each channel, as a JPEG keeps it. */
const near = (color: readonly number[], wanted: readonly number[]): boolean =>
  wanted.every((level, channel) => Math.abs((color[channel] ?? -255) - level) <= 12);

/**
 * Holds back the pictures of task pages the main process sends the app's windows, or lets them
 * go again, so the view's streamed picture lags behind the page as a slow link leaves it. Run
 * again it sets the same state, so a read the main process loses is safe to repeat.
 */
async function holdFrames(app: ElectronApplication, held: boolean): Promise<void> {
  await readInMain(() =>
    app.evaluate(({ webContents }, held) => {
      type Sends = {
        send: (channel: string, ...args: unknown[]) => void;
        framesHeld?: boolean;
        heldSend?: boolean;
      };
      // Every web contents, since the main process sends the pictures to whichever shows the app.
      for (const each of webContents.getAllWebContents()) {
        const contents = each as unknown as Sends;
        if (!contents.heldSend) {
          const send = contents.send.bind(contents);
          contents.send = (channel, ...args) => {
            if (channel === "inf:browser:frame" && contents.framesHeld) return;
            send(channel, ...args);
          };
          contents.heldSend = true;
        }
        contents.framesHeld = held;
      }
    }, held),
  );
}

/** A picture part of a provider request, as the bytes it carries. */
function pictureBytes(part: unknown): Buffer {
  const text = JSON.stringify(part);
  const data =
    text.match(/"data":"([A-Za-z0-9+/=]+)"/)?.[1] ?? text.match(/base64,([A-Za-z0-9+/=]+)/)?.[1];
  if (!data) throw new Error("the picture carries no data");
  return Buffer.from(data, "base64");
}

/** A PNG or JPEG's own size, read from its header. */
function pictureSize(part: unknown): { width: number; height: number } {
  const bytes = pictureBytes(part);
  if (bytes.readUInt32BE(0) === 0x89504e47)
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  for (let at = 2; at < bytes.length; ) {
    const marker = bytes.readUInt16BE(at);
    const length = bytes.readUInt16BE(at + 2);
    if (marker >= 0xffc0 && marker <= 0xffc2)
      return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
    at += 2 + length;
  }
  throw new Error("the picture is neither PNG nor JPEG");
}
