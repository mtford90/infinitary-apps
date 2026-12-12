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
import { api, model, placedWorldHooks, world } from "../../../../tests/helpers/placedWorld";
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
 * shows or an address's query; sent from the home as the Crewmate column sends them, those notes
 * reach the crewmate there in its next request to its model; a pick asked of a document the page
 * has since left is not read.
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
const TYPED = {
  name: "Sam Typed",
  notes: "Gate code 4471",
  locker: "Locker 2290",
  dial: "Dial 8812",
};
// The value a control announces through ARIA, set as a person sets it.
const TURNS = "Turns 3318";
// The key's tail, which the page draws apart from its prefix, is a secret on its own, and so
// is the tail without its last letters, which the page draws apart once more.
const SECRETS = [
  KEY,
  KEY.slice(11),
  KEY.slice(11, -7),
  TOKEN,
  ...Object.values(TYPED),
  "3318",
  "access_token",
  "api_key",
];
const PAGE = `<!doctype html><title>Sign up</title>
<style>body { margin: 0; font: 16px sans-serif } form { padding: 20px; width: 320px }
#dark:checked ~ #theme-words { color: white; background: black }</style>
<form id="sign-up" class="sign-up">
<label>Name <input id="name" name="name"></label>
<div id="notes" contenteditable title="Paste your api_key here" style="height: 40px; border: 1px solid"></div>
<button id="send" type="submit" data-session="${KEY}" aria-label="Send as ${KEY}">Send</button>
<a id="billing" href="/billing?access_token=${TOKEN}#invoice">Billing</a>
<button id="keep" type="button" aria-labelledby="keep-as notes">Keep</button><span id="keep-as">Keep as</span>
<button id="save" type="button" aria-labelledby="save-as">Save</button><span id="save-as">Save draft</span>
<div id="locker" role="button" tabindex="0">Open <locker-code></locker-code></div>
<div id="vault" role="button" tabindex="0">Vault <span id="dial"></span></div>
<input id="pin" aria-hidden="true" tabindex="-1" style="display: block; width: 120px">
<div id="guests" role="group" aria-label="Guests">Guests <span role="spinbutton" tabindex="0" aria-valuenow="3318" aria-valuetext="${TURNS}">turns</span></div>
<p id="shown-key" aria-hidden="true" style="margin: 0">Your key ${KEY}</p>
</form>
<h2 style="margin: 0; font-size: 16px"><span id="key-title">Signing key</span></h2>
<p id="split-key" aria-hidden="true" style="margin: 0"><span id="key-start">${KEY.slice(0, 11)}</span><b id="key-end">${KEY.slice(11)}</b><button id="key-copy" type="button">Copy</button></p>
<div style="position: relative; height: 24px">
<input type="radio" name="theme" id="light" checked style="position: absolute; left: 0; top: 0; margin: 0">
<input type="radio" name="theme" id="dark" style="position: absolute; left: 0; top: 0; margin: 0">
<p id="theme-words" style="margin: 0 0 0 30px">Theme</p>
</div>
<p id="glued-key" aria-hidden="true" style="margin: 0">Key<span id="glued-start">${KEY.slice(0, 11)}</span><code id="glued-code">${KEY.slice(11)}</code></p>
<p id="late-key" aria-hidden="true" style="margin: 0"><svg width="12" height="12"><desc>${"Words ".repeat(800)}</desc></svg>${"Words ".repeat(40)}<span>${KEY.slice(0, 11)}</span><b>${KEY.slice(11)}</b></p>
<p id="long-key" aria-hidden="true" style="margin: 0; font-size: 2px">${"Words ".repeat(200)}${KEY.slice(0, 11)}<b id="long-end" style="font-size: 16px">${KEY.slice(11)}</b></p>
<p style="margin: 0">Saved <span>${KEY.slice(0, 11)}</span><span id="paste-as">${KEY.slice(11)}</span></p>
<button id="paste" type="button" aria-labelledby="paste-as">Paste</button>
<p style="margin: 0"><label for="go">Open g</label><span>${KEY.slice(1)}</span></p>
<button id="go" type="button" aria-label="Go big">Go</button>
<p style="margin: 0">Key: ${KEY.slice(0, -7)}<span id="tail" role="button" tabindex="0" aria-labelledby="tail-name">${KEY.slice(-7)}</span></p>
<p style="margin: 0">Saved <span>${KEY.slice(0, 11)}</span><span id="tail-name">${KEY.slice(11)}</span></p>
<script>
let code;
customElements.define("locker-code", class extends HTMLElement {
  constructor() {
    super();
    code = document.createElement("input");
    this.attachShadow({ mode: "closed" }).append(code);
  }
});
window.typeCode = (words) => { code.value = words; };
// An ordinary element, not a custom one, holding a field in a closed shadow root.
const dial = document.createElement("input");
document.getElementById("dial").attachShadow({ mode: "closed" }).append(dial);
window.typeDial = (words) => { dial.value = words; };
</script>`;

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

/** Every word of a request the computer's crewmate sent its model, as the model reads them. */
function sentText(request: (typeof api.requests)[number] | undefined): string {
  const messages = (request?.body.messages ?? []) as { content: unknown }[];
  return messages
    .flatMap((message) =>
      typeof message.content === "string"
        ? [message.content]
        : Array.isArray(message.content)
          ? message.content.flatMap((part: { type?: string; text?: string }) =>
              part.type === "text" && part.text ? [part.text] : [],
            )
          : [],
    )
    .join("\n");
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
       document.getElementById("notes").textContent = ${JSON.stringify(TYPED.notes)};
       typeCode(${JSON.stringify(TYPED.locker)});
       typeDial(${JSON.stringify(TYPED.dial)});`,
    );

    const places = (await home.places(task)) as Extract<TaskBrowserPlaces, { ok: true }>;
    // Offered on the page photographed there while its layout held still.
    expect(places).toMatchObject({
      ok: true,
      elements: true,
      picture: { width: places.width, height: places.height },
    });
    expect(places.picture?.data.startsWith("iVBORw0KGgo")).toBe(true);
    const document = places.document ?? "";
    const browsers = home;
    /** Lights the part at a spot of the page and picks it: the part the pick answers. */
    const pickAt = async ({ at }: { at: { x: number; y: number } }) => {
      const lit = await browsers.element(task, { at, document });
      if (!lit.ok || !lit.ref) throw new Error(`nothing lit at ${at.x}, ${at.y}`);
      const pick = await browsers.element(task, { pick: lit.ref, document });
      if (!pick.ok || !pick.element) throw new Error(`nothing picked at ${at.x}, ${at.y}`);
      return pick.element;
    };
    expect(document).not.toBe("");
    // The picture's covers there: the field and the editable notes, each where it shows, and a
    // field and a key the page hides from its outline, found among the page's own elements.
    const name = await middleOf(engine, url, "name");
    const notes = await middleOf(engine, url, "notes");
    const pin = await middleOf(engine, url, "pin");
    const shownKey = await middleOf(engine, url, "shown-key");
    for (const field of [name.box, notes.box, pin.box, shownKey.box])
      expect(places.covers).toContainEqual({
        x: Math.floor(field.x),
        y: Math.floor(field.y),
        width: expect.any(Number),
        height: expect.any(Number),
      });
    // A key the page draws in two styled parts after a heading, left out of its outline, is
    // covered part by part, and neither the heading's words nor the button right after it are;
    // so is a key styled in parts right after a word, with nothing between them, and the end of a
    // key that starts at the end of a long text.
    const covered = ({ x, y }: { x: number; y: number }) =>
      (places.covers ?? []).some(
        (cover) =>
          x >= cover.x && x < cover.x + cover.width && y >= cover.y && y < cover.y + cover.height,
      );
    for (const part of ["key-start", "key-end", "glued-start", "glued-code", "long-end"])
      expect(covered((await middleOf(engine, url, part)).at)).toBe(true);
    for (const part of ["key-title", "key-copy"])
      expect(covered((await middleOf(engine, url, part)).at)).toBe(false);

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
    expect(pickedKeep.element.name).toBe("");
    // A button named by a label elsewhere in the page that holds nothing typed keeps that name.
    const pickedSave = await pickAt(await middleOf(engine, url, "save"));
    expect(pickedSave.name).toBe("Save draft");
    // A button named by a label elsewhere that shows a key's end, its start drawn just before.
    const pickedPaste = await pickAt(await middleOf(engine, url, "paste"));
    expect(pickedPaste.name).toBe(KEY_HIDDEN);
    // A button the browser names by its own label, beside a label the browser does not use whose
    // last letter starts a key: the name keeps every letter.
    const pickedGo = await pickAt(await middleOf(engine, url, "go"));
    expect(pickedGo.name).toBe("Go big");
    // A key's last letters, named by a label showing the key's end, which holds them too: the
    // name reads hidden whole, as do the words.
    const pickedTail = await pickAt(await middleOf(engine, url, "tail"));
    expect(pickedTail.text).toBe(KEY_HIDDEN);
    expect(pickedTail.name).toBe(KEY_HIDDEN);

    // A part whose name the browser reads through a closed shadow root, here a field's words.
    const locker = await middleOf(engine, url, "locker");
    const litLocker = await home.element(task, {
      at: { x: Math.round(locker.box.x + 8), y: locker.at.y },
      document,
    });
    expect(litLocker).toMatchObject({ ok: true, label: "div#locker" });
    if (!litLocker.ok || !litLocker.ref) throw new Error("nothing lit over the locker button");
    const pickedLocker = await home.element(task, { pick: litLocker.ref, document });
    if (!pickedLocker.ok || !pickedLocker.element)
      throw new Error("the locker button was not picked");

    // A part the browser names through an ordinary element's closed shadow root, here a field's
    // words, and a group holding a control that announces its value.
    const vault = await middleOf(engine, url, "vault");
    const litVault = await home.element(task, {
      at: { x: Math.round(vault.box.x + 8), y: vault.at.y },
      document,
    });
    expect(litVault).toMatchObject({ ok: true, label: "div#vault" });
    if (!litVault.ok || !litVault.ref) throw new Error("nothing lit over the vault button");
    const pickedVault = await home.element(task, { pick: litVault.ref, document });
    if (!pickedVault.ok || !pickedVault.element) throw new Error("the vault button was not picked");
    const guests = await middleOf(engine, url, "guests");
    const litGuests = await home.element(task, {
      at: { x: Math.round(guests.box.x + 8), y: guests.at.y },
      document,
    });
    expect(litGuests).toMatchObject({ ok: true, label: "div#guests" });
    if (!litGuests.ok || !litGuests.ref) throw new Error("nothing lit over the guests");
    const pickedGuests = await home.element(task, { pick: litGuests.ref, document });
    if (!pickedGuests.ok || !pickedGuests.element) throw new Error("the guests were not picked");
    // The line holding the key the page draws in two styled parts, a step out from its first.
    const keyStart = await middleOf(engine, url, "key-start");
    const litStart = await home.element(task, { at: keyStart.at, document });
    if (!litStart.ok || !litStart.ref) throw new Error("nothing lit over the key's first part");
    const litLine = await home.element(task, { from: litStart.ref, step: "parent", document });
    expect(litLine).toMatchObject({ ok: true, label: "p#split-key" });
    if (!litLine.ok || !litLine.ref) throw new Error("nothing lit over the key's line");
    const pickedLine = await home.element(task, { pick: litLine.ref, document });
    if (!pickedLine.ok || !pickedLine.element) throw new Error("the key's line was not picked");
    expect(pickedLine.element.text).toBe(`${KEY_HIDDEN} Copy`);
    // The key's bold end alone, picked where it shows: the part holds no key's prefix.
    const keyEnd = await middleOf(engine, url, "key-end");
    const litEnd = await home.element(task, { at: keyEnd.at, document });
    expect(litEnd).toMatchObject({ ok: true, label: "b#key-end" });
    if (!litEnd.ok || !litEnd.ref) throw new Error("nothing lit over the key's end");
    const pickedEnd = await home.element(task, { pick: litEnd.ref, document });
    if (!pickedEnd.ok || !pickedEnd.element) throw new Error("the key's end was not picked");
    expect(pickedEnd.element.text).toBe(KEY_HIDDEN);
    // A key styled in parts right after a word, its line and its end alone, and a key styled in
    // parts past the words' budget and a picture's long description the HTML leaves out.
    const pickedGlued = await pickAt(await middleOf(engine, url, "glued-key"));
    expect(pickedGlued.text).toBe(`Key${KEY_HIDDEN}`);
    const pickedGluedEnd = await pickAt(await middleOf(engine, url, "glued-code"));
    expect(pickedGluedEnd.text).toBe(KEY_HIDDEN);
    const pickedLate = await pickAt(await middleOf(engine, url, "late-key"));
    expect(pickedLate.html).toContain(`<b>${KEY_HIDDEN}</b>`);
    // The end of a key that starts at the end of a text longer than the line the core reads.
    const pickedLongEnd = await pickAt(await middleOf(engine, url, "long-end"));
    expect(pickedLongEnd.text).toBe(KEY_HIDDEN);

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
    const picks = [
      noteOf(picked.element, "Send should say what it sends"),
      noteOf(pickedNotes.element, "The notes need a hint"),
      noteOf(pickedKeep.element, "Keep needs its own name"),
      noteOf(pickedSave, "Save should say where"),
      noteOf(pickedPaste, "Paste should not be named by a key"),
      noteOf(pickedGo, "Go should say where"),
      noteOf(pickedTail, "Nor should the key's last letters"),
      noteOf(pickedLocker.element, "Open needs a label"),
      noteOf(pickedVault.element, "The vault needs a label"),
      noteOf(pickedGuests.element, "Guests needs a hint"),
      noteOf(pickedLine.element, "The key should not show here"),
      noteOf(pickedEnd.element, "Nor its end"),
      noteOf(pickedGlued, "Nor a key after a word"),
      noteOf(pickedGluedEnd, "Nor that key's end"),
      noteOf(pickedLate, "Nor a key past the words' budget"),
      noteOf(pickedLongEnd, "Nor the end of a key after a long text"),
    ];
    const said = pointedAtLines(picks).join("\n");
    expect(said).toContain(`in the ${places.width}×${places.height} picture`);
    expect(said).toContain('element <button>, selector "button#send"');
    expect(said).toContain('element <div>, selector "div#notes"');
    expect(said).toContain('element <button>, selector "button#keep"');
    expect(said).toContain(`on button "Send as ${KEY_HIDDEN}"`);
    expect(said).toContain('on button "Save draft"');
    expect(said).toContain(`on button "${KEY_HIDDEN}"`);
    expect(said).toContain('on button "Go big"');
    expect(said).toContain(`title=\\"${REDACTED}\\"`);
    expect(said).toContain('element <div>, selector "div#vault"');
    expect(said).toContain(`on group "Guests"`);
    expect(said).toContain(`${KEY_HIDDEN}</span>`);
    expect(said).toContain(`<b id=\\"key-end\\">${KEY_HIDDEN}</b>`);
    for (const secret of SECRETS) expect(said).not.toContain(secret);

    // The captain sends them from the home; the crewmate there reads them in its next request.
    const asked = api.requests.length;
    const words = "Six parts of the sign-up page.";
    expect(
      await at.home().supervisor.steer.steerFromCrewmateTab(task, words, { notes: picks }),
    ).toEqual({ ok: true });
    await expect
      .poll(() => api.requests.slice(asked).find((request) => sentText(request).includes(words)), {
        timeout: 20_000,
      })
      .toBeDefined();
    const reads = sentText(
      api.requests.slice(asked).find((request) => sentText(request).includes(words)),
    );
    for (const line of said.split("\n")) expect(reads).toContain(line);
    for (const secret of SECRETS) expect(reads).not.toContain(secret);

    // The page changes there after the picture was taken without moving any box: no ask is
    // answered on the picture held before, and the page held again answers.
    await page?.evaluate(`document.getElementById("send").style.color = "rgb(200, 0, 0)"`);
    expect(await home.element(task, { at: send.at, document })).toEqual({ ok: false });
    const again = (await home.places(task)) as Extract<TaskBrowserPlaces, { ok: true }>;
    const recolored = again.document ?? "";
    expect(recolored).not.toBe(document);
    expect(await home.element(task, { at: send.at, document: recolored })).toMatchObject({
      ok: true,
      label: "button#send",
    });

    // A style rule changes in place there, which no element of the page records and which moves
    // no box: no ask is answered on the picture held before, and the page held again answers.
    await page?.evaluate(
      `document.styleSheets[0].cssRules[0].style.background = "rgb(250, 250, 200)"`,
    );
    expect(await home.element(task, { at: send.at, document: recolored })).toEqual({ ok: false });
    const restyled =
      ((await home.places(task)) as Extract<TaskBrowserPlaces, { ok: true }>).document ?? "";
    expect(restyled).not.toBe(recolored);
    expect(await home.element(task, { at: send.at, document: restyled })).toMatchObject({
      ok: true,
      label: "button#send",
    });

    // A check passes there to another control in the same box, which no element of the page
    // records and which moves no box or rule, while the words beside them change colour: no ask
    // is answered on the picture held before, and the page held again answers.
    await page?.evaluate(`document.getElementById("dark").checked = true`);
    expect(await home.element(task, { at: send.at, document: restyled })).toEqual({ ok: false });
    const rechecked =
      ((await home.places(task)) as Extract<TaskBrowserPlaces, { ok: true }>).document ?? "";
    expect(rechecked).not.toBe(restyled);
    expect(await home.element(task, { at: send.at, document: rechecked })).toMatchObject({
      ok: true,
      label: "button#send",
    });

    // The page's layout moves there after the picture was taken: no ask is answered on it.
    await page?.evaluate(`document.getElementById("notes").style.height = "90px"`);
    expect(await home.element(task, { at: send.at, document: rechecked })).toEqual({ ok: false });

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
  60_000,
);
