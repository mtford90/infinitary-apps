import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { KEY_HIDDEN } from "@core/keyFormats";
import { PlacedBrowsers } from "@core/placed/placedBrowsers";
import { type CardNote, PAGE_NOTE_KEY, PAGE_NOTE_KIND, pointedAtLines } from "@shared/cardNotes";
import { REDACTED } from "@shared/pageElement";
import type { TaskBrowserPlaces } from "@shared/taskBrowser";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { bundleAxiProcess } from "../../../../tests/helpers/axiProcessBundle";
import { chromiumTempEnv } from "../../../../tests/helpers/browserChromiumTemp";
import { model, placedWorldHooks, world } from "../../../../tests/helpers/placedWorld";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { type ChromeEngine, createChromeEngine } from "./chromeEngine";
import { findChrome } from "./findChrome";

/**
 * Point at's Part of the page on a computer that runs work (docs/task-browser.md, "Picking an
 * element"; the approved element-grab plan: it works for a browser on another computer). The
 * computer is the work mode as it composes itself, joined to a home over the real pairing and
 * connection (`tests/helpers/placedWorld.ts`), and its task's page is open in the installed
 * Google Chrome, whose page reads are the ones the built-in engine runs (`pageProtocol.ts`).
 * The home lights a part, steps from it and picks it as Point at asks, and the note the pick
 * makes tells the crewmate what the part is, never what was typed into the page, a key it
 * shows or an address's query; a pick asked of a document the page has since left is not read.
 * A computer without Chrome has nothing to drive, so the file is a probe and skips there.
 */

placedWorldHooks({ now: Date.now, reset: () => {} });

const chrome =
  process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
    ? undefined
    : findChrome(process.platform, process.env, homedir());

// Assembled so no scanner reads this file as holding a key, as the page's own words do.
const KEY = ["github", "pat", "11FIXTURE0INVENTED0NOT0A0KEY0000000"].join("_");
const TOKEN = "tok-5f2a9c";
const TYPED = { name: "Sam Typed", notes: "Gate code 4471" };
const PAGE = `<!doctype html><title>Sign up</title>
<style>body { margin: 0; font: 16px sans-serif } form { padding: 20px; width: 320px }</style>
<form id="sign-up" class="sign-up">
<label>Name <input id="name" name="name"></label>
<div id="notes" contenteditable title="Paste your api_key here" style="height: 40px; border: 1px solid"></div>
<button id="send" type="submit" data-session="${KEY}" aria-label="Send as ${KEY}">Send</button>
<a id="billing" href="/billing?access_token=${TOKEN}#invoice">Billing</a>
<button id="keep" type="button" aria-labelledby="keep-as notes">Keep</button><span id="keep-as">Keep as</span>
</form>`;

let axiEntry: string;
const servers: Server[] = [];
const engines: ChromeEngine[] = [];

beforeAll(async () => {
  axiEntry = await bundleAxiProcess();
}, 60_000);

afterEach(async () => {
  await Promise.all(engines.splice(0).map((engine) => engine.stop()));
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))),
  );
});

afterAll(async () => {
  await Promise.all(engines.splice(0).map((engine) => engine.stop()));
});

/** The page's own server on this computer, as a crewmate's project serves it. */
async function served(): Promise<string> {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(request.url?.startsWith("/billing") ? "<title>Billing</title>" : PAGE);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

/** The computer's engine: its installed Chrome, with nothing kept beyond the test. */
function chromeThere(): ChromeEngine {
  const dir = scratchDir("infinitary-placed-pick-chrome-");
  const engine = createChromeEngine({
    executable: () => chrome,
    platform: process.platform,
    profileDir: join(dir, "profile"),
    downloadsDir: join(dir, "downloads"),
    env: chromiumTempEnv,
    // No page here copies or pastes: the computer's own clipboard is never touched.
    clipboard: {
      readText: () => "",
      keep: () => undefined,
      clear: () => undefined,
      empty: () => true,
    },
    log: () => undefined,
  });
  engines.push(engine);
  return engine;
}

/** The center of a part of the page, in the page's own pixels. */
async function middleOf(engine: ChromeEngine, url: string, id: string) {
  const page = engine.pages().find((each) => each.url().startsWith(url));
  if (!page) throw new Error("the page is not open there");
  const box = JSON.parse(
    (await page.evaluate(
      `JSON.stringify(document.getElementById(${JSON.stringify(id)}).getBoundingClientRect())`,
    )) as string,
  ) as { x: number; y: number; width: number; height: number };
  return {
    at: { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) },
    box,
  };
}

it.skipIf(!chrome)(
  "the home lights, steps from and picks parts of a work computer's page in Chrome, and each note says what the part is and nothing typed",
  async () => {
    const task = "sign-up-page";
    const engine = chromeThere();
    let home: PlacedBrowsers | undefined;
    const at = await world(undefined, {
      taskChannel: axiEntry,
      taskBrowserOrders: true,
      pages: { open: (input) => engine.open(input) },
      browsers: () => home,
    });
    const devices = at.home().devices;
    home = new PlacedBrowsers({
      devices: {
        version: (id) => devices.version(id),
        ask: (id, channel, args) => devices.ask(id, channel, args),
        onWorkDevice: () => () => {},
      },
      computers: () => [at.deviceId],
      deviceOf: () => at.deviceId,
      nameOf: () => "Work computer",
      note: () => {},
      onChange: () => {},
      onReturned: () => {},
      log: () => {},
    });
    model([{ text: "The page is open." }]);
    await at.start(task);
    const url = await served();
    const there = at.computerBrowsers();
    if (!there) throw new Error("the computer opened no task channel");
    const opened = await there.browsers.forTask(task).navigate({ url });
    expect(opened).toMatchObject({ page: { title: "Sign up" } });
    const page = engine.pages().find((each) => each.url().startsWith(url));
    // The crewmate typed into the page's field and its editable notes.
    await page?.evaluate(
      `document.getElementById("name").value = ${JSON.stringify(TYPED.name)};
       document.getElementById("notes").textContent = ${JSON.stringify(TYPED.notes)};`,
    );

    const places = (await home.places(task)) as Extract<TaskBrowserPlaces, { ok: true }>;
    expect(places).toMatchObject({ ok: true, elements: true });
    const document = places.document ?? "";
    expect(document).not.toBe("");
    // The picture's covers there: the field and the editable notes, each where it shows.
    const name = await middleOf(engine, url, "name");
    const notes = await middleOf(engine, url, "notes");
    for (const field of [name.box, notes.box])
      expect(places.covers).toContainEqual({
        x: Math.floor(field.x),
        y: Math.floor(field.y),
        width: expect.any(Number),
        height: expect.any(Number),
      });

    const send = await middleOf(engine, url, "send");
    const lit = await home.element(task, { at: send.at, document });
    expect(lit).toMatchObject({ ok: true, label: "button#send" });
    if (!lit.ok || !lit.ref) throw new Error("nothing lit under the Send button");
    expect(await home.element(task, { from: lit.ref, step: "parent", document })).toMatchObject({
      ok: true,
      label: "form#sign-up.sign-up",
    });
    const picked = await home.element(task, { pick: lit.ref, document });
    if (!picked.ok || !picked.element) throw new Error("the Send button was not picked");

    // The editable notes, picked directly: its title matches a secret's name and is redacted.
    const litNotes = await home.element(task, { at: notes.at, document });
    expect(litNotes).toMatchObject({ ok: true, label: "div#notes" });
    if (!litNotes.ok || !litNotes.ref) throw new Error("nothing lit over the notes");
    const pickedNotes = await home.element(task, { pick: litNotes.ref, document });
    if (!pickedNotes.ok || !pickedNotes.element) throw new Error("the notes were not picked");

    // A button named by its own label and the typed notes: its name carries the notes' words.
    const keep = await middleOf(engine, url, "keep");
    const litKeep = await home.element(task, { at: keep.at, document });
    expect(litKeep).toMatchObject({ ok: true, label: "button#keep" });
    if (!litKeep.ok || !litKeep.ref) throw new Error("nothing lit over Keep");
    const pickedKeep = await home.element(task, { pick: litKeep.ref, document });
    if (!pickedKeep.ok || !pickedKeep.element) throw new Error("Keep was not picked");

    // What the crewmate reads: each pick's note as Point at makes it beside the page, over a
    // picture held at the page's own size, named by the part's role and name.
    const noteOf = (element: NonNullable<typeof picked.element>, comment: string): CardNote => ({
      kind: PAGE_NOTE_KIND,
      key: PAGE_NOTE_KEY,
      start: 0,
      line: 1,
      excerpt: places.title,
      comment,
      place: { width: places.width, height: places.height, box: element.box },
      page: {
        url: places.url,
        title: places.title,
        ...(element.role ? { under: { role: element.role, name: element.name } } : {}),
        element,
      },
    });
    const said = pointedAtLines([
      noteOf(picked.element, "Send should say what it sends"),
      noteOf(pickedNotes.element, "The notes need a hint"),
      noteOf(pickedKeep.element, "Keep needs its own name"),
    ]).join("\n");
    expect(said).toContain(`in the ${places.width}×${places.height} picture`);
    expect(said).toContain('element <button>, selector "button#send"');
    expect(said).toContain('element <div>, selector "div#notes"');
    expect(said).toContain('element <button>, selector "button#keep"');
    expect(said).toContain(`on button "Send as ${KEY_HIDDEN}"`);
    expect(said).toContain(`title=\\"${REDACTED}\\"`);
    for (const secret of [KEY, TOKEN, TYPED.name, TYPED.notes, "access_token", "api_key"])
      expect(said).not.toContain(secret);

    // The page goes to another document there: an ask naming the one the captain held reads nothing.
    await there.browsers.forTask(task).navigate({ url: `${url}?again` });
    await expect
      .poll(async () => {
        const now = await home?.places(task);
        return now?.ok ? now.document : undefined;
      })
      .not.toBe(document);
    expect(await home.element(task, { pick: lit.ref, document })).toEqual({ ok: false });
    expect(await home.element(task, { at: send.at, document })).toEqual({ ok: false });
    home.dispose();
  },
  30_000,
);
