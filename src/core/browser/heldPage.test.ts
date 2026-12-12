import type { PageElementQuestion, PageElementRef } from "@shared/pageElement";
import { describe, expect, it } from "vitest";
import {
  HELD_KEY,
  HELD_OTHER_KEY,
  HELD_TYPED,
  heldNode,
  heldReading,
  heldReads,
} from "../../../tests/helpers/heldPageReading";
import type { HostPageName } from "../host";
import { KEY_HIDDEN } from "../keyFormats";
import { heldAnswer, holdPage } from "./heldPage";

/**
 * Point at's Part of the page on one held page (docs/task-browser.md, "Picking an element"), on a
 * sign-up page as installed Chrome read it (tests/helpers/heldPageReading.ts). Intent: the
 * approved element-grab plan - a pick names the part a person pointed at by its selector, path,
 * safe HTML, words, role and name, and never carries what was typed or a key - and the review of
 * it the captain chose: every answer comes from the one snapshot its picture was taken with, and
 * a name is kept only where that snapshot spells it from the source the browser named.
 */

const reading = heldReading();
/** The frame the page's own document runs in, as Chrome named it. */
const frame = reading.hits.send?.hit?.frame ?? "";

function held() {
  const page = holdPage(reading.snapshot, reading.viewport);
  if (!page) throw new Error("the recorded page holds no page to pick from");
  return page;
}

const ref = (id: string): PageElementRef => ({ node: heldNode(reading, id), frame });
const point = (id: string) => {
  const hit = reading.hits[id];
  if (!hit) throw new Error(`the recording has no hit test of #${id}`);
  return hit.at;
};
type Lit = { ref: PageElementRef; box: unknown; label: string };
const ask = async (question: PageElementQuestion, page = heldReads(reading)) =>
  (await heldAnswer(held(), page, question)) as
    | (Lit & { element?: Record<string, unknown> })
    | null;
const pick = async (at: PageElementRef, page = heldReads(reading)) =>
  (await ask({ pick: at }, page))?.element;
const everyPick = () => Promise.all(Object.keys(reading.names).map((id) => pick(ref(id))));

describe("Part of the page on the page its picture holds", () => {
  it("lights the element a person points at: around its words, the field or the frame under the pointer", async () => {
    expect(await ask({ at: point("send") })).toEqual({
      ref: ref("send"),
      box: { x: 20, y: 91, width: 47.140625, height: 21 },
      label: "button#send",
    });
    expect((await ask({ at: point("notes") }))?.label).toBe("div#notes");
    // Chrome's hit test finds the help page's paragraph, in the frame's own document.
    expect(await ask({ at: point("help") })).toEqual({
      ref: ref("help"),
      box: { x: 20, y: 296, width: 204, height: 64 },
      label: "iframe#help",
    });
  });

  it("lights nothing where the held page drew no such part", async () => {
    const page = heldReads(reading);
    const found = (hit: { node: number; frame: string } | null) => ({
      ...page,
      nodeAt: async () => hit,
    });
    const send = { node: heldNode(reading, "send"), frame };
    expect(await ask({ at: point("send") }, found(null))).toBeNull();
    expect(await ask({ at: point("send") }, found({ node: 999_999, frame }))).toBeNull();
    expect(await ask({ at: point("send") }, found({ ...send, frame: "0".repeat(32) }))).toBeNull();
    // The page moved after its picture: the browser finds the button where the hold drew the link.
    expect(await ask({ at: point("billing") }, found(send))).toBeNull();
  });

  it("steps among the parts the picture shows", async () => {
    expect((await ask({ from: ref("send"), step: "parent" }))?.label).toBe("div.row");
    expect((await ask({ from: ref("send"), step: "next" }))?.label).toBe("button.ghost");
    expect(await ask({ from: ref("send"), step: "previous" })).toBeNull();
    expect((await ask({ from: ref("split-key"), step: "child" }))?.label).toBe("span#key-start");
    // The page's body is not a part to pick, nor a part the picture does not show.
    expect(await ask({ from: ref("sign-up"), step: "parent" })).toBeNull();
    expect(await ask({ pick: ref("hidden-key") })).toBeNull();
  });

  it("reads a pick's selector, path, HTML, words, role and name from the held page", async () => {
    expect(await pick(ref("send"))).toMatchObject({
      tag: "button",
      selector: "button#send",
      path: "#sign-up > .row > #send",
      html: `<button id="send" type="submit" aria-label="Send as ${KEY_HIDDEN}">Send</button>`,
      text: "Send",
      role: "button",
      name: `Send as ${KEY_HIDDEN}`,
      box: { x: 20, y: 91, width: 47.140625, height: 21 },
      styles: { display: "block" },
    });
    expect(await pick(ref("billing"))).toMatchObject({
      selector: "a#billing",
      // The address is resolved on the page's own base and left bare, where a token rides.
      html: '<a id="billing" href="http://localhost:5173/app/billing">Billing</a>',
      text: "Billing",
      name: "Billing",
    });
    expect(await pick(ref("logo"))).toMatchObject({
      html: '<img id="logo" alt="Logo" src="http://localhost:5173/app/logo.png">',
      name: "Logo",
    });
  });

  it("names a part with no id by its classes and its place among its kind", async () => {
    const cancel = await ask({ from: ref("send"), step: "next" });
    const later = cancel && (await ask({ from: cancel.ref, step: "next" }));
    expect(cancel && (await pick(cancel.ref))).toMatchObject({
      selector: "button.ghost:nth-of-type(2)",
      path: "#sign-up > .row > .ghost",
      text: "Cancel",
    });
    expect(later && (await pick(later.ref))).toMatchObject({
      selector: "button.ghost:nth-of-type(3)",
      text: "Later",
    });
  });

  it("picks a part inside a closed shadow tree, with no selector, which cannot reach one", async () => {
    // Chrome's hit test finds the field the dial's shadow tree draws.
    const field = await ask({ at: point("dial") });
    expect(field?.label).toBe("input");
    expect(field && (await pick(field.ref))).toMatchObject({
      selector: "",
      path: "#sign-up > #dial > input",
      html: "<input>",
    });
  });

  it("reads no words a person typed, nor what a field holds, into any pick", async () => {
    expect(await pick(ref("name"))).toMatchObject({
      html: '<input id="name" name="name">',
      text: "",
      name: "Name",
    });
    expect(await pick(ref("notes"))).toMatchObject({
      // Its title holds a secret's name.
      html: '<div id="notes" title="[redacted]"></div>',
      text: "",
      name: "",
    });
    // Its style lets a person write in it.
    expect(await pick(ref("memo"))).toMatchObject({ html: '<p id="memo"></p>', text: "" });
    const all = JSON.stringify(await everyPick());
    for (const typed of HELD_TYPED) expect(all).not.toContain(typed);
  });

  it("hides a key the page shows, whole or in parts, wherever a pick carries words", async () => {
    expect(await pick(ref("split-key"))).toMatchObject({
      text: `${KEY_HIDDEN} Copy`,
      html: `<p id="split-key"><span id="key-start">${KEY_HIDDEN}</span><b id="key-end">${KEY_HIDDEN}</b><button id="key-copy" type="button">Copy</button></p>`,
    });
    expect(await pick(ref("key-end"))).toMatchObject({ text: KEY_HIDDEN });
    expect(await pick(ref("paste"))).toMatchObject({ name: KEY_HIDDEN });
    const all = JSON.stringify(await everyPick());
    expect(all).not.toContain(HELD_KEY.slice(0, 11));
    expect(all).not.toContain(HELD_KEY.slice(11));
  });

  // Intent: review of the element-grab change - a piece of a key the page shows is hidden in an
  // attribute a pick carries, as in its words, where no key format alone would find it.
  it("hides a piece of a key the page shows in every attribute a pick carries, and makes no selector, path or label of one", async () => {
    expect(await pick(ref("paste-key"))).toMatchObject({
      html: `<button id="paste-key" type="button" aria-label="Paste ${KEY_HIDDEN}">Paste key</button>`,
      name: `Paste ${KEY_HIDDEN}`,
    });
    expect(await pick(ref("pieces"))).toMatchObject({
      html: `<p id="pieces"><button id="paste-key" type="button" aria-label="Paste ${KEY_HIDDEN}">Paste key</button><span class="tag-${KEY_HIDDEN}" title="Copy ${KEY_HIDDEN}" role="note" aria-label="Copy ${KEY_HIDDEN}"><b id="copy-words">Copy key</b></span></p>`,
    });
    // The span is named by its role in the path, and by its tag alone in its label.
    expect(await pick(ref("copy-words"))).toMatchObject({
      path: '#sign-up > #pieces > span[role="note"] > #copy-words',
    });
    const span = await ask({ from: ref("copy-words"), step: "parent" });
    expect(span?.label).toBe("span");
    expect(span && (await pick(span.ref))).toMatchObject({ selector: "p#pieces > span" });
  });

  // Intent: review of the element-grab change - a piece of a shown key hidden first must not take
  // another key's prefix and leave the rest of that key in a verified name.
  it("hides a key the page names only in an attribute whole, though it starts as a key the page shows does", async () => {
    expect(await pick(ref("other-key"))).toMatchObject({
      html: `<button id="other-key" type="button" aria-label="Open ${KEY_HIDDEN}">Open</button>`,
      name: `Open ${KEY_HIDDEN}`,
    });
    expect(JSON.stringify(await everyPick())).not.toContain(HELD_OTHER_KEY.slice(11));
  });

  it("keeps a name only where the held page spells it from the source the browser named", async () => {
    expect(await pick(ref("save"))).toMatchObject({ name: "Save draft" });
    expect(await pick(ref("shout"))).toMatchObject({ name: "SEND NOW" });
    // Chrome's name runs on into the words typed into the notes the button names.
    expect(await pick(ref("keep"))).toMatchObject({ name: "" });
    const naming = (name: HostPageName) => ({ ...heldReads(reading), nameOf: async () => name });
    const named = async (id: string, name: HostPageName) =>
      (await pick(ref(id), naming(name)))?.name;
    expect(
      await named("save", { role: "button", name: "Save draft", source: { type: "contents" } }),
    ).toBe("");
    expect(
      await named("send", {
        role: "button",
        name: "Send",
        source: { type: "attribute", attribute: "data-name" },
      }),
    ).toBe("");
    expect(
      await named("save", {
        role: "button",
        name: "Save draft",
        source: { type: "relatedElement", related: [999_999] },
      }),
    ).toBe("");
    expect(await named("billing", { role: "link", name: "Billing" })).toBe("");
    // Its labelling words, its title and its own words spell one name: Chrome reads the first.
    expect(await pick(ref("twin"))).toMatchObject({ name: "Done" });
    const twin = (source: HostPageName["source"]) =>
      named("twin", { role: "button", name: "Done", source });
    expect(await twin({ type: "attribute", attribute: "aria-label" })).toBe("");
    expect(await twin({ type: "attribute", attribute: "title" })).toBe("Done");
  });

  it("covers each field, part written to, key and frame holding one in its picture", () => {
    expect(held().covers).toEqual([
      // The name field, the notes and the words typed into them.
      { x: 67, y: 20, width: 154, height: 21 },
      { x: 20, y: 41, width: 360, height: 42 },
      { x: 21, y: 42, width: 114, height: 18 },
      // The key's two pieces, twice.
      { x: 20, y: 145, width: 84, height: 18 },
      { x: 103, y: 145, width: 344, height: 18 },
      { x: 20, y: 206, width: 84, height: 18 },
      { x: 103, y: 206, width: 341, height: 18 },
      // The memo its style makes written to, and its words.
      { x: 20, y: 253, width: 360, height: 18 },
      { x: 20, y: 253, width: 45, height: 18 },
      // The dial's field in its shadow tree, and the help frame holding a field.
      { x: 203, y: 275, width: 154, height: 21 },
      { x: 20, y: 296, width: 204, height: 64 },
    ]);
  });

  it("holds no page whose snapshot it cannot cover whole", () => {
    const snapshot = structuredClone(reading.snapshot);
    const document = snapshot.documents?.[0];
    const at = document?.nodes?.backendNodeId?.indexOf(heldNode(reading, "name")) ?? -1;
    const row = document?.layout?.nodeIndex?.indexOf(at) ?? -1;
    if (!document?.layout?.bounds || row < 0) throw new Error("the name field is not laid out");
    document.layout.bounds[row] = [];
    expect(holdPage(snapshot, reading.viewport)).toBeNull();
    expect(holdPage({ ...reading.snapshot, documents: [] }, reading.viewport)).toBeNull();
  });
});
