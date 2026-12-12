import { TASK_BROWSER_PAGE } from "@shared/taskBrowser";
import { describe, expect, it } from "vitest";
import {
  type FakePage,
  formNodes,
  harness,
  PICTURE,
} from "../../../tests/helpers/taskBrowserStandIn";
import { KEY_HIDDEN } from "../keyFormats";
import type { BrowserNode } from "./outline";

/**
 * What the captain's Point at reads of a task's page (docs/task-browser.md,
 * "Pointing at a page"), against the stand-in host
 * (tests/helpers/taskBrowserStandIn.ts): the outline's names with their boxes,
 * and the page's address and title as its crewmate's own reads give them.
 */

function shownForm(page: FakePage): BrowserNode[] {
  return formNodes().map((node) => {
    const box = node.target === undefined ? undefined : page.boxes.get(node.target);
    return box ? { ...node, onScreen: true, box } : node;
  });
}

async function opened(url: string) {
  const h = harness();
  const browser = h.browsers.forTask("t1");
  await browser.navigate({ url });
  const page = h.pages[0] as FakePage;
  page.nodeList = shownForm(page);
  return { ...h, browser, page, handle: { session: h.browsers.session, generation: 1 } };
}

describe("what Point at reads of a task's page", () => {
  it("names what the page shows with its boxes, at the page's size, with its address and title", async () => {
    const { browsers } = await opened("http://localhost:5173/sign-up?step=2#seat");
    expect(await browsers.places("t1")).toEqual({
      ok: true,
      ...TASK_BROWSER_PAGE,
      // No one signed in here: the address reads whole, as the crewmate's own reads give it.
      url: "http://localhost:5173/sign-up?step=2#seat",
      title: "Sign up",
      places: [
        { role: "textbox", name: "Name", x: 100, y: 200, width: 200, height: 20 },
        { role: "combobox", name: "Seat", x: 100, y: 240, width: 120, height: 20 },
        { role: "button", name: "Send", x: 10, y: 300, width: 60, height: 30 },
      ],
    });
  });

  it("reads nothing a page was typed into, and records nothing", async () => {
    const { browsers, page, notes } = await opened("http://localhost:5173/sign-up");
    const before = [...notes];
    const read = await browsers.places("t1");
    // The seat the page holds is a value: only the control's name is read.
    expect(JSON.stringify(read)).not.toContain("Aisle");
    expect(notes).toEqual(before);
    expect(page.effects).not.toContain("capture");
  });

  it("gives the address bare and hides a key while the captain holds the browser and once it is handed back, as the crewmate's reads do", async () => {
    const { browsers, page, handle } = await opened("https://aurora.example/sign-in");
    // An invented key in GitHub's personal token format, built here so no file holds one whole.
    const key = ["github", "pat", "11FIXTURE0INVENTED0NOT0A0KEY0000000"].join("_");
    expect(await browsers.takeControl("t1", handle)).toEqual({ ok: true });
    // The key is in the address's path too, where taking off the query leaves it.
    page.current = `https://aurora.example/tokens/${key}/bookings?session=s3cret#top`;
    page.pageTitle = `Token ${key}`;
    page.nodeList = shownForm(page).map((node) =>
      node.role === "button" ? { ...node, name: `Copy ${key}` } : node,
    );
    // A first hold may be a sign-in under way: the crewmate's next read is after the return.
    const held = await browsers.places("t1");
    expect(await browsers.returnControl("t1", handle)).toEqual({ ok: true });
    const read = await browsers.places("t1");
    expect(held).toEqual(read);
    expect(read).toMatchObject({
      ok: true,
      url: `https://aurora.example/tokens/${KEY_HIDDEN}/bookings`,
      title: `Token ${KEY_HIDDEN}`,
    });
    expect(read.ok && read.places.at(-1)?.name).toBe(`Copy ${KEY_HIDDEN}`);
    expect(JSON.stringify(read)).not.toContain(key);
    expect(JSON.stringify(read)).not.toContain("s3cret");
  });

  it("answers that it could not be read for a task with no browser, or a page that is gone", async () => {
    const { browsers, page } = await opened("http://localhost:5173/sign-up");
    expect(await browsers.places("t2")).toEqual({ ok: false });
    page.nodes = async () => {
      throw new Error("the page's connection closed");
    };
    expect(await browsers.places("t1")).toEqual({ ok: false });
  });
});

/**
 * Point at's Part of the page (docs/task-browser.md, "Picking an element"). Intent: the approved
 * element-grab plan - the host reads the part under the pointer from the page itself, the core
 * checks it before any view has it, and nothing is recorded before the captain sends.
 */
describe("what Part of the page reads of a task's page", () => {
  const key = ["github", "pat", "11FIXTURE0INVENTED0NOT0A0KEY0000000"].join("_");
  const read = {
    ref: { node: 30, frame: "8A1F6C0E5B2D4F7A9C3E1B0D2F4A6C8E" },
    box: { x: 10, y: 300, width: 60, height: 30 },
    label: "button#send",
    element: {
      tag: "button",
      selector: "#send",
      path: "form#sign-up > button#send",
      html: `<button id="send">Send ${key}</button>`,
      text: `Send ${key}`,
      role: "button",
      name: "Send",
      box: { x: 10, y: 300, width: 60, height: 30 },
      styles: {},
    },
  };

  /** The document whose picture Point at holds, as the outline's read names it. */
  const held = async (browsers: Awaited<ReturnType<typeof opened>>["browsers"]) => {
    const places = await browsers.places("t1");
    if (!places.ok || !places.document) throw new Error("the page offers no parts to pick");
    return places.document;
  };

  it("offers the tool only on a page whose host reads its parts", async () => {
    const { browsers, page } = await opened("http://localhost:5173/sign-up");
    expect(await browsers.places("t1")).not.toHaveProperty("elements");
    expect(await browsers.element("t1", { at: { x: 40, y: 310 }, document: "d1" })).toEqual({
      ok: false,
    });
    page.element = async () => read;
    expect(await browsers.places("t1")).toMatchObject({ ok: true, elements: true });
  });

  it("gives a pick's read checked, at the page's size, and records nothing", async () => {
    const { browsers, page, notes } = await opened("http://localhost:5173/sign-up");
    const asked: unknown[] = [];
    page.element = async (ask) => {
      asked.push(ask);
      return read;
    };
    const before = [...notes];
    const document = await held(browsers);
    const effects = [...page.effects];
    const picked = await browsers.element("t1", { pick: read.ref, document });
    expect(asked).toEqual([{ pick: read.ref }]);
    expect(picked).toMatchObject({
      ok: true,
      ...TASK_BROWSER_PAGE,
      ref: read.ref,
      element: {
        text: `Send ${KEY_HIDDEN}`,
        html: `<button id="send">Send ${KEY_HIDDEN}</button>`,
      },
    });
    expect(JSON.stringify(picked)).not.toContain(key);
    // Lighting a part up carries no read, even when the host gave one.
    expect(await browsers.element("t1", { at: { x: 40, y: 310 }, document })).not.toHaveProperty(
      "element",
    );
    expect(notes).toEqual(before);
    expect(page.effects).toEqual(effects);
  });

  it("answers that nothing is there for a task with no browser, a pick the host could not read, or a page that is gone", async () => {
    const { browsers, page } = await opened("http://localhost:5173/sign-up");
    page.element = async () => null;
    const document = await held(browsers);
    expect(await browsers.element("t2", { pick: read.ref, document })).toEqual({ ok: false });
    expect(await browsers.element("t1", { pick: read.ref, document })).toEqual({ ok: false });
    page.element = async () => {
      throw new Error("the page's connection closed");
    };
    expect(await browsers.element("t1", { from: read.ref, step: "parent", document })).toEqual({
      ok: false,
    });
  });

  // Intent: a pick lands only on the picture of the page it was read from (review of the
  // element-grab change: bind outline, hover, step and pick to the held page).
  it("answers only while the page shows the document whose picture the captain holds", async () => {
    const { browsers, browser, page } = await opened("http://localhost:5173/sign-up");
    page.element = async () => read;
    const first = await held(browsers);
    expect(await browsers.element("t1", { pick: read.ref, document: first })).toMatchObject({
      ok: true,
    });
    // The page moves on, here to its next step: the held picture shows a document it left.
    await browser.navigate({ url: "http://localhost:5173/sign-up/seat" });
    expect(await browsers.element("t1", { pick: read.ref, document: first })).toEqual({
      ok: false,
    });
    const next = await held(browsers);
    expect(next).not.toBe(first);
    // A read the page answers once it already moved within the document lands nowhere either.
    page.element = async () => {
      await page.load("http://localhost:5173/sign-up/seat#aisle");
      return read;
    };
    expect(await browsers.element("t1", { pick: read.ref, document: next })).toEqual({
      ok: false,
    });
  });

  // Intent: the picture Point at holds, its covers and every part an ask lights show one page
  // (review of the element-grab change: bind frame, covers and hit tests to one page state).
  it("offers its parts on a picture taken while the page held still, and answers no ask once the page moved", async () => {
    const { browsers, page } = await opened("http://localhost:5173/sign-up");
    page.element = async () => read;
    expect(await browsers.places("t1")).toMatchObject({
      ok: true,
      elements: true,
      picture: { data: PICTURE.data, ...TASK_BROWSER_PAGE },
    });
    const document = await held(browsers);
    expect(await browsers.element("t1", { pick: read.ref, document })).toMatchObject({ ok: true });
    // The page scrolls, or a part of it grows, after the picture was taken.
    page.laidOut = "layout-2";
    expect(await browsers.element("t1", { pick: read.ref, document })).toEqual({ ok: false });
    // It moves while the host reads the part.
    const next = await held(browsers);
    page.element = async () => {
      page.laidOut = "layout-3";
      return read;
    };
    expect(await browsers.element("t1", { at: { x: 40, y: 310 }, document: next })).toEqual({
      ok: false,
    });
  });

  it("offers no part on a page that keeps moving, or whose host cannot read its layout", async () => {
    const { browsers, page } = await opened("http://localhost:5173/sign-up");
    page.element = async () => read;
    let moves = 0;
    page.layout = async () => `layout-${++moves}`;
    const moving = await browsers.places("t1");
    expect(moving).toMatchObject({ ok: true, places: expect.any(Array) });
    for (const pickOnly of ["elements", "document", "covers", "picture"])
      expect(moving).not.toHaveProperty(pickOnly);
    page.layout = undefined;
    expect(await browsers.places("t1")).not.toHaveProperty("elements");
  });

  it("names where a pick's picture is covered: the fields the page shows", async () => {
    const { browsers, page } = await opened("http://localhost:5173/sign-up");
    page.element = async () => read;
    expect(await browsers.places("t1")).toMatchObject({
      covers: [
        { x: 100, y: 200, width: 200, height: 20 },
        { x: 100, y: 240, width: 120, height: 20 },
      ],
    });
  });

  // Intent: review of the element-grab change - a pick's picture covers every field the page
  // shows, the outline's or not, and goes nowhere where the page's own fields cannot be read.
  it("covers a field the page's elements show beyond its outline, and covers nothing where those cannot be read", async () => {
    const { browsers, page } = await opened("http://localhost:5173/sign-up");
    page.element = async () => read;
    page.fields = async () => [
      { x: 100, y: 200, width: 200, height: 20 },
      { x: 600, y: 420, width: 160, height: 24 },
    ];
    expect(await browsers.places("t1")).toMatchObject({
      covers: [
        { x: 100, y: 200, width: 200, height: 20 },
        { x: 100, y: 240, width: 120, height: 20 },
        { x: 600, y: 420, width: 160, height: 24 },
      ],
    });
    page.fields = async () => null;
    const unread = await browsers.places("t1");
    expect(unread).toMatchObject({ ok: true, elements: true });
    expect(unread).not.toHaveProperty("covers");
  });

  // Intent: review of the element-grab change - the tab and document are checked after the
  // page's key is read, so a page replaced while it is read never answers.
  it("answers no ask when the page leaves its document while its key is read after the pick", async () => {
    const { browsers, page } = await opened("http://localhost:5173/sign-up");
    page.element = async () => read;
    const document = await held(browsers);
    let reads = 0;
    page.layout = async () => {
      reads += 1;
      if (reads === 2) await page.load("http://localhost:5173/sign-up/seat");
      return page.laidOut;
    };
    expect(await browsers.element("t1", { pick: read.ref, document })).toEqual({ ok: false });
    expect(reads).toBe(2);
  });
});
