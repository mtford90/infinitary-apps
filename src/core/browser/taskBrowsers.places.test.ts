import { TASK_BROWSER_PAGE } from "@shared/taskBrowser";
import { describe, expect, it } from "vitest";
import { HELD_KEY, heldNode, heldReading, heldReads } from "../../../tests/helpers/heldPageReading";
import {
  type FakePage,
  harness,
  PICTURE,
  shownForm,
} from "../../../tests/helpers/taskBrowserStandIn";
import { KEY_HIDDEN } from "../keyFormats";

/**
 * What the captain's Point at reads of a task's page (docs/task-browser.md,
 * "Pointing at a page"), against the stand-in host
 * (tests/helpers/taskBrowserStandIn.ts): the outline's names with their boxes,
 * and the page's address and title as its crewmate's own reads give them.
 */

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
 * Point at's Part of the page (docs/task-browser.md, "Picking an element"), on a sign-up page as
 * installed Chrome read it (tests/helpers/heldPageReading.ts). Intent: the approved element-grab
 * plan - the host answers the part under the pointer from the page itself, the core checks it
 * before any view has it, and nothing is recorded before the captain sends - and the review of it
 * the captain chose: one held reading of the page answers every ask on its picture, and no part
 * is offered where that reading or its covers cannot be trusted.
 */
describe("what Part of the page reads of a task's page", () => {
  const reading = heldReading();
  const send = reading.hits.send?.at ?? { x: 0, y: 0 };
  const ref = { node: heldNode(reading, "send"), frame: reading.hits.send?.hit?.frame ?? "" };

  /** A page whose host reads its parts as Chrome read the recorded one. */
  async function readable(url = "http://localhost:5173/sign-up") {
    const opening = await opened(url);
    Object.assign(opening.page, heldReads(reading));
    return opening;
  }

  /** The document whose picture Point at holds, as the outline's read names it. */
  const held = async (browsers: Awaited<ReturnType<typeof opened>>["browsers"]) => {
    const places = await browsers.places("t1");
    if (!places.ok || !places.document) throw new Error("the page offers no parts to pick");
    return places.document;
  };

  it("offers the tool only on a page whose host reads its parts", async () => {
    const { browsers, page } = await opened("http://localhost:5173/sign-up");
    expect(await browsers.places("t1")).not.toHaveProperty("elements");
    expect(await browsers.element("t1", { at: send, document: "d1" })).toEqual({ ok: false });
    Object.assign(page, heldReads(reading));
    expect(await browsers.places("t1")).toMatchObject({ ok: true, elements: true });
  });

  it("gives a pick's read checked, at the page's size, and records nothing", async () => {
    const { browsers, page, notes } = await readable();
    const named: number[] = [];
    const nameOf = page.nameOf;
    page.nameOf = async (node) => {
      named.push(node);
      return (await nameOf?.(node)) ?? null;
    };
    const before = [...notes];
    const document = await held(browsers);
    const effects = [...page.effects];
    // Lighting a part up reads no name.
    expect(await browsers.element("t1", { at: send, document })).toEqual({
      ok: true,
      ...TASK_BROWSER_PAGE,
      ref,
      box: { x: 20, y: 91, width: 47, height: 21 },
      label: "button#send",
    });
    expect(named).toEqual([]);
    const picked = await browsers.element("t1", { pick: ref, document });
    expect(named).toEqual([ref.node]);
    expect(picked).toMatchObject({
      ok: true,
      ...TASK_BROWSER_PAGE,
      ref,
      element: {
        tag: "button",
        selector: "button#send",
        html: `<button id="send" type="submit" aria-label="Send as ${KEY_HIDDEN}">Send</button>`,
        text: "Send",
        name: `Send as ${KEY_HIDDEN}`,
        box: { x: 20, y: 91, width: 47, height: 21 },
      },
    });
    expect(JSON.stringify(picked)).not.toContain(HELD_KEY);
    expect(notes).toEqual(before);
    expect(page.effects).toEqual(effects);
  });

  it("answers that nothing is there for a task with no browser, a part the page it holds has not, or a page that is gone", async () => {
    const { browsers, page } = await readable();
    const document = await held(browsers);
    expect(await browsers.element("t2", { pick: ref, document })).toEqual({ ok: false });
    expect(await browsers.element("t1", { pick: { ...ref, node: 999_999 }, document })).toEqual({
      ok: false,
    });
    page.nodeAt = async () => {
      throw new Error("the page's connection closed");
    };
    expect(await browsers.element("t1", { at: send, document })).toEqual({ ok: false });
  });

  // Intent: a pick lands only on the picture of the page it was read from (review of the
  // element-grab change: bind outline, hover, step and pick to the held page).
  it("answers only while the page shows the document whose picture the captain holds", async () => {
    const { browsers, browser, page } = await readable();
    const first = await held(browsers);
    expect(await browsers.element("t1", { pick: ref, document: first })).toMatchObject({
      ok: true,
    });
    // The page moves on, here to its next step: the held picture shows a document it left.
    await browser.navigate({ url: "http://localhost:5173/sign-up/seat" });
    expect(await browsers.element("t1", { pick: ref, document: first })).toEqual({ ok: false });
    const next = await held(browsers);
    expect(next).not.toBe(first);
    // A name the page answers once it already moved within the document lands nowhere either.
    const nameOf = page.nameOf;
    page.nameOf = async (node) => {
      await page.load("http://localhost:5173/sign-up/seat#aisle");
      return (await nameOf?.(node)) ?? null;
    };
    expect(await browsers.element("t1", { pick: ref, document: next })).toEqual({ ok: false });
  });

  // Intent: the picture Point at holds, its covers and every part an ask lights show one page
  // (review of the element-grab change: bind frame, covers and hit tests to one page state).
  it("offers its parts on a picture taken while the page held still, and answers no ask once the page moved", async () => {
    const { browsers, page } = await readable();
    expect(await browsers.places("t1")).toMatchObject({
      ok: true,
      elements: true,
      picture: { data: PICTURE.data, ...TASK_BROWSER_PAGE },
    });
    const document = await held(browsers);
    expect(await browsers.element("t1", { pick: ref, document })).toMatchObject({ ok: true });
    // The page scrolls, or a part of it grows, after the picture was taken.
    page.laidOut = "layout-2";
    expect(await browsers.element("t1", { pick: ref, document })).toEqual({ ok: false });
    // It moves while the browser finds the part under the pointer.
    const next = await held(browsers);
    const nodeAt = page.nodeAt;
    page.nodeAt = async (point) => {
      page.laidOut = "layout-3";
      return (await nodeAt?.(point)) ?? null;
    };
    expect(await browsers.element("t1", { at: send, document: next })).toEqual({ ok: false });
  });

  // Intent: an ask on a picture answers from that picture's own hold, never a later one's
  // (review of the element-grab change: keep each snapshot bound to its own picture).
  it("answers each picture from its own hold, though the page's layout key stayed the same, and none once two newer ones are held", async () => {
    const { browsers, page } = await readable();
    const first = await held(browsers);
    // Inside a closed shadow tree, which the layout key does not see, the page moved its parts
    // down by 40 pixels before the next picture was taken.
    const moved = structuredClone(reading.snapshot);
    for (const bounds of moved.documents?.[0]?.layout?.bounds ?? [])
      if (bounds.length >= 4) bounds[1] = (bounds[1] ?? 0) + 40;
    page.snapshot = async () => structuredClone(moved);
    const second = await held(browsers);
    expect(second).not.toBe(first);
    expect(await browsers.element("t1", { at: send, document: first })).toMatchObject({
      ok: true,
      box: { x: 20, y: 91, width: 47, height: 21 },
    });
    expect(await browsers.element("t1", { pick: ref, document: second })).toMatchObject({
      ok: true,
      box: { x: 20, y: 131, width: 47, height: 21 },
    });
    // The point the first picture shows the button at shows none of it in the second.
    expect(await browsers.element("t1", { at: send, document: second })).toEqual({ ok: false });
    const third = await held(browsers);
    expect(await browsers.element("t1", { pick: ref, document: first })).toEqual({ ok: false });
    for (const document of [second, third])
      expect(await browsers.element("t1", { pick: ref, document })).toMatchObject({ ok: true });
  });

  it("offers no part on a page that keeps moving, or whose host cannot read its layout", async () => {
    const { browsers, page } = await readable();
    let moves = 0;
    page.layout = async () => `layout-${++moves}`;
    const moving = await browsers.places("t1");
    expect(moving).toMatchObject({ ok: true, places: expect.any(Array) });
    for (const pickOnly of ["elements", "document", "covers", "picture"])
      expect(moving).not.toHaveProperty(pickOnly);
    page.layout = undefined;
    expect(await browsers.places("t1")).not.toHaveProperty("elements");
  });

  // Intent: review of the element-grab change - a pick's picture covers every field the page
  // shows, the outline's or not.
  it("names where a pick's picture is covered: the outline's fields, and each one the page's own elements show", async () => {
    const { browsers } = await readable();
    expect(await browsers.places("t1")).toMatchObject({
      covers: [
        // The outline's name and seat fields.
        { x: 100, y: 200, width: 200, height: 20 },
        { x: 100, y: 240, width: 120, height: 20 },
        // The page's own name field, notes, key, memo, shadow field and frame (heldPage.test.ts).
        { x: 67, y: 20, width: 154, height: 21 },
        { x: 20, y: 41, width: 360, height: 42 },
        { x: 20, y: 145, width: 84, height: 18 },
        { x: 103, y: 145, width: 344, height: 18 },
        { x: 20, y: 206, width: 84, height: 18 },
        { x: 103, y: 206, width: 341, height: 18 },
        { x: 20, y: 253, width: 360, height: 18 },
        { x: 203, y: 275, width: 154, height: 21 },
        { x: 20, y: 296, width: 204, height: 64 },
      ],
    });
  });

  // Intent: the review of the element-grab change the captain chose - no part is offered where
  // the page's own reading, or where its picture must be covered, cannot be trusted.
  it("offers no part where the page's own elements cannot be read whole", async () => {
    const { browsers, page } = await readable();
    page.snapshot = async () => null;
    const unread = await browsers.places("t1");
    expect(unread).toMatchObject({ ok: true, places: expect.any(Array) });
    for (const pickOnly of ["elements", "document", "covers", "picture"])
      expect(unread).not.toHaveProperty(pickOnly);
    // A field laid out with no box: where it shows cannot be covered.
    page.snapshot = async () => {
      const snapshot = structuredClone(reading.snapshot);
      const document = snapshot.documents?.[0];
      const at = document?.nodes?.backendNodeId?.indexOf(heldNode(reading, "name")) ?? -1;
      const row = document?.layout?.nodeIndex?.indexOf(at) ?? -1;
      if (document?.layout?.bounds && row >= 0) document.layout.bounds[row] = [];
      return snapshot;
    };
    expect(await browsers.places("t1")).not.toHaveProperty("elements");
  });

  // Intent: review of the element-grab change - the tab and document are checked after the
  // page's key is read, so a page replaced while it is read never answers.
  it("answers no ask when the page leaves its document while its key is read after the pick", async () => {
    const { browsers, page } = await readable();
    const document = await held(browsers);
    let reads = 0;
    page.layout = async () => {
      reads += 1;
      if (reads === 2) await page.load("http://localhost:5173/sign-up/seat");
      return page.laidOut;
    };
    expect(await browsers.element("t1", { pick: ref, document })).toEqual({ ok: false });
    expect(reads).toBe(2);
  });
});
