import { ELEMENT_BUDGET, pageElementAnswerSchema, REDACTED, TRUNCATED } from "@shared/pageElement";
import { describe, expect, it } from "vitest";
import { KEY_HIDDEN } from "../keyFormats";
import { checkedAnswer } from "./elementChecks";

/**
 * The core's check of a part of the page Point at picked (docs/task-browser.md, "Picking an
 * element"). Intent: the approved element-grab plan - keep every Point at rule (keys hidden, an
 * address without its query or fragment) and port Orca's payload checks - before a pick reaches
 * a view, a note or a crewmate.
 */

const LAID_OUT = { width: 1280, height: 800 };
// Assembled so no scanner reads this file as holding a key, as places.test.ts does.
const KEY = ["github", "pat", "11FIXTURE0INVENTED0NOT0A0KEY0000000"].join("_");

/**
 * What the host's read answers for the key row of a settings page, as pageGrab.ts writes it: the
 * button named by its own words, read in its own line, unless a test says how else.
 */
function keyRowRead(element: Record<string, unknown> = {}) {
  const read: Record<string, unknown> = {
    tag: "button",
    selector: "#copy-key",
    path: "main > section.keys > div.key-row > button#copy-key",
    html: `<button id="copy-key" class="primary" type="button">Copy ${KEY}</button>`,
    text: `Copy ${KEY}`,
    role: "button",
    name: `Copy ${KEY}`,
    box: { x: 312.4, y: 188.6, width: 96, height: 32.5 },
    styles: { display: "inline-flex", color: "rgb(255, 255, 255)", "font-size": "13px" },
    react: "KeyRow > CopyButton",
    source: "src/settings/KeyRow.tsx:41:7",
    ...element,
  };
  return {
    ref: { node: 412, frame: "8A1F6C0E5B2D4F7A9C3E1B0D2F4A6C8E" },
    box: { x: 312.4, y: 188.6, width: 96, height: 32.5 },
    label: "button#copy-key.primary",
    element: {
      naming: [[{ text: read.text, around: read.around, runs: read.runs }]],
      ...read,
    },
  };
}

describe("what a picked part of the page carries (approved element-grab plan)", () => {
  it("keeps the pick's place, label and read, with the page's own pixels rounded", () => {
    const answer = checkedAnswer(
      keyRowRead({ text: "Copy", name: "Copy", html: "<button>Copy</button>" }),
      LAID_OUT,
      true,
    );
    expect(answer).toEqual({
      ok: true,
      width: 1280,
      height: 800,
      ref: { node: 412, frame: "8A1F6C0E5B2D4F7A9C3E1B0D2F4A6C8E" },
      box: { x: 312, y: 189, width: 96, height: 33 },
      label: "button#copy-key.primary",
      element: {
        tag: "button",
        selector: "#copy-key",
        path: "main > section.keys > div.key-row > button#copy-key",
        html: "<button>Copy</button>",
        text: "Copy",
        role: "button",
        name: "Copy",
        box: { x: 312, y: 189, width: 96, height: 33 },
        styles: { display: "inline-flex", color: "rgb(255, 255, 255)", "font-size": "13px" },
        react: "KeyRow > CopyButton",
        source: "src/settings/KeyRow.tsx:41:7",
      },
    });
  });

  it("hides a key the page shows in the pick's words, its HTML and its name", () => {
    const answer = checkedAnswer(keyRowRead(), LAID_OUT, true);
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.element.text).toBe(`Copy ${KEY_HIDDEN}`);
    expect(answer.element.name).toBe(`Copy ${KEY_HIDDEN}`);
    expect(answer.element.html).toBe(
      `<button id="copy-key" class="primary" type="button">Copy ${KEY_HIDDEN}</button>`,
    );
    expect(JSON.stringify(answer)).not.toContain(KEY);
  });

  it("hides a key the page writes across tags, in the pick's HTML, words and name", () => {
    // The key row of a page that styles a key's prefix apart, as the host's read writes it: the
    // HTML's tags between the parts, and the words and name as the line shows them.
    const start = "github_pat_";
    const rest = KEY.slice(start.length);
    const answer = checkedAnswer(
      keyRowRead({
        html: `<button id="copy-key" type="button">Copy <span>${start}</span><b>${rest}</b></button>`,
      }),
      LAID_OUT,
      true,
    );
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.element.html).toBe(
      `<button id="copy-key" type="button">Copy <span>${KEY_HIDDEN}</span><b>${KEY_HIDDEN}</b></button>`,
    );
    expect(answer.element.text).toBe(`Copy ${KEY_HIDDEN}`);
    expect(answer.element.name).toBe(`Copy ${KEY_HIDDEN}`);
    expect(JSON.stringify(answer)).not.toContain(rest);
  });

  it("hides the piece of a key a picked part shows, read with the line around it", () => {
    // The same key row with only the bold end picked: the host's read sends the words its line
    // shows before it, so the end is read as part of the key and never leaves alone.
    const rest = KEY.slice("github_pat_".length);
    const answer = checkedAnswer(
      {
        ...keyRowRead({
          tag: "b",
          selector: "#copy-key > b",
          path: "main > section.keys > div.key-row > button#copy-key > b",
          html: `<b>${rest}</b>`,
          text: rest,
          role: "",
          name: "",
          around: { before: ["Copy ", "github_pat_"], after: [] },
        }),
        label: "b",
      },
      LAID_OUT,
      true,
    );
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.element.html).toBe(`<b>${KEY_HIDDEN}</b>`);
    expect(answer.element.text).toBe(KEY_HIDDEN);
    expect(JSON.stringify(answer)).not.toContain(rest);
    // The line around the pick is read, never sent.
    expect(JSON.stringify(answer)).not.toContain("Copy github_pat_");
  });

  it("hides the end of a key styled in parts that starts right after a word", () => {
    // The page draws "Key", then the key's prefix and its end apart, with nothing between: the
    // key's first text starts it though the word before it runs on.
    const rest = KEY.slice("github_pat_".length);
    const answer = checkedAnswer(
      {
        ...keyRowRead({
          tag: "b",
          selector: "#key > b",
          path: "main > section.keys > p#key > b",
          html: `<b>${rest}</b>`,
          text: rest,
          role: "",
          name: "",
          around: { before: ["Key", "github_pat_"], after: [] },
          runs: [rest],
        }),
        label: "b",
      },
      LAID_OUT,
      true,
    );
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.element.text).toBe(KEY_HIDDEN);
    expect(JSON.stringify(answer)).not.toContain(rest);
  });

  it("keeps the words after a key the page styles in parts", () => {
    // A key row whose next control sits right after the key's last part, with no space between
    // them in the HTML: the host's read keeps the control's words apart, so they stay.
    const start = "github_pat_";
    const rest = KEY.slice(start.length);
    const answer = checkedAnswer(
      keyRowRead({
        tag: "div",
        selector: "div.key-row",
        path: "main > section.keys > div.key-row",
        html: `<div class="key-row"><span>${start}</span><b>${rest}</b><button>Settings</button> expires soon</div>`,
        text: `${KEY} Settings expires soon`,
        role: "",
        name: "",
      }),
      LAID_OUT,
      true,
    );
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.element.html).toBe(
      `<div class="key-row"><span>${KEY_HIDDEN}</span><b>${KEY_HIDDEN}</b><button>Settings</button> expires soon</div>`,
    );
    expect(answer.element.text).toBe(`${KEY_HIDDEN} Settings expires soon`);
  });

  it("hides a whole key the part shows right after a word, with nothing between them", () => {
    // Joined to the word before it, the key no longer starts a word; the text the host reads it
    // in on its own (`runs`) still shows it whole.
    const answer = checkedAnswer(
      keyRowRead({
        tag: "p",
        selector: "p#key",
        path: "main > section.keys > p#key",
        html: `<p id="key">Key<code>${KEY}</code></p>`,
        text: `Key${KEY}`,
        role: "",
        name: "",
        runs: ["Key", KEY],
      }),
      LAID_OUT,
      true,
    );
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.element.text).toBe(`Key${KEY_HIDDEN}`);
    expect(answer.element.html).toBe(`<p id="key">Key<code>${KEY_HIDDEN}</code></p>`);
    expect(JSON.stringify(answer)).not.toContain(KEY.slice(11));
  });

  it("reads a name or path naming a credential as redacted, and keeps the page's own words", () => {
    const answer = checkedAnswer(
      {
        ...keyRowRead({
          selector: 'input[name="client_secret"]',
          path: "form#sign-in > input#password",
          text: "Forgot your password?",
        }),
        label: "input#password",
      },
      LAID_OUT,
      true,
    );
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.label).toBe(REDACTED);
    // A selector redacted would find nothing: it is left out, and the path says where it is.
    expect(answer.element.selector).toBe("");
    expect(answer.element.path).toBe(REDACTED);
    // Orca keeps the page's words: only names and paths read off the markup are redacted.
    expect(answer.element.text).toBe("Forgot your password?");
  });

  // Intent: a selector a pick carries finds the picked part (review of the element-grab change:
  // selector must find the picked node).
  it("leaves out a selector cut short or with a key hidden in it, since it would find another part", () => {
    const long = `main > ${"div.row > ".repeat(80)}button.go`;
    const keyed = `button[data-session="${KEY}"]`;
    for (const selector of [long, keyed]) {
      const answer = checkedAnswer({ ...keyRowRead({ selector }) }, LAID_OUT, true);
      if (!answer.ok || !answer.element) throw new Error("the pick was refused");
      expect(answer.element.selector).toBe("");
    }
  });

  it("drops attributes that are not safe to carry and bares every address in the HTML", () => {
    const html = [
      '<form action="https://app.example.com/session?return_to=%2Fbilling#top" method="post">',
      '<a href="https://app.example.com/callback?code=4/0AY0e-g7&amp;state=xyz#done" data-token="9f8e7d" class="link">Back</a>',
      '<a href="javascript:alert(1)">Run</a>',
      // A token in the query goes with the query, so the address itself stays.
      '<a href="https://app.example.com/billing?access_token=tok-5f2a9c">Billing</a>',
      '<input type="email" name="email" value="sam@example.com" placeholder="Email" aria-label="Email">',
      '<img src="https://cdn.example.com/avatar.png?sig=abc123" alt="Sam" onerror="steal()">',
      '<span title="api_key help">Help</span>',
      "</form>",
    ].join("");
    const answer = checkedAnswer(keyRowRead({ tag: "form", html }), LAID_OUT, true);
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.element.html).toBe(
      [
        '<form action="https://app.example.com/session" method="post">',
        '<a href="https://app.example.com/callback" class="link">Back</a>',
        '<a href="">Run</a>',
        '<a href="https://app.example.com/billing">Billing</a>',
        '<input type="email" name="email" placeholder="Email" aria-label="Email">',
        '<img src="https://cdn.example.com/avatar.png" alt="Sam">',
        `<span title="${REDACTED}">Help</span>`,
        "</form>",
      ].join(""),
    );
  });

  // Review of the element grab: a value a control announces through ARIA is what was set in it.
  it("drops the value a control announces through aria-valuetext and aria-valuenow", () => {
    const html =
      '<div role="group" aria-label="Guests"><span role="spinbutton" aria-valuemin="1" ' +
      'aria-valuemax="12" aria-valuenow="4471" aria-valuetext="4471 guests">guests</span></div>';
    const answer = checkedAnswer(keyRowRead({ tag: "div", html }), LAID_OUT, true);
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.element.html).toBe(
      '<div role="group" aria-label="Guests"><span role="spinbutton" aria-valuemin="1" ' +
        'aria-valuemax="12">guests</span></div>',
    );
  });

  it("drops the user and password an address in the HTML holds", () => {
    const html =
      '<nav><a href="https://sam:hunter2-7731@app.example.com/billing?tab=cards#top">Billing</a>' +
      '<img src="https://deploy:tok-5f2a9c@cdn.example.com/logo.png" alt="Logo"></nav>';
    const answer = checkedAnswer(keyRowRead({ tag: "nav", html }), LAID_OUT, true);
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.element.html).toBe(
      '<nav><a href="https://app.example.com/billing">Billing</a>' +
        '<img src="https://cdn.example.com/logo.png" alt="Logo"></nav>',
    );
  });

  // Intent: a pick is never lost to its own check - what the core cuts, a view's IPC check takes.
  it("keeps a pick whose style runs past its budget, cut to what a view takes", () => {
    // A long font stack, as a page with many fallbacks computes one.
    const family = Array.from({ length: 40 }, (_, at) => `"Brand Sans ${at}"`).join(", ");
    expect(family.length).toBeGreaterThan(ELEMENT_BUDGET.style);
    const answer = checkedAnswer(keyRowRead({ styles: { "font-family": family } }), LAID_OUT, true);
    expect(pageElementAnswerSchema.safeParse(answer).success).toBe(true);
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.element.styles["font-family"]).toBe(
      `${family.slice(0, ELEMENT_BUDGET.style)}${TRUNCATED}`,
    );
  });

  it("cuts each part to its budget without splitting a character in two", () => {
    // The budget's last character is the first half of an emoji, so the cut ends before it.
    const text = `${"a".repeat(ELEMENT_BUDGET.text - 1)}😀 and more words`;
    const answer = checkedAnswer(keyRowRead({ text }), LAID_OUT, true);
    if (!answer.ok || !answer.element) throw new Error("the pick was refused");
    expect(answer.element.text).toBe(`${"a".repeat(ELEMENT_BUDGET.text - 1)}${TRUNCATED}`);
    const long = checkedAnswer(keyRowRead({ path: "div > ".repeat(200) }), LAID_OUT, true);
    if (!long.ok || !long.element) throw new Error("the pick was refused");
    expect(long.element.path).toHaveLength(ELEMENT_BUDGET.path + TRUNCATED.length);
  });

  it("answers nothing for a pick whose read is missing or is not an element", () => {
    expect(checkedAnswer({ ...keyRowRead(), element: undefined }, LAID_OUT, true)).toEqual({
      ok: false,
    });
    expect(checkedAnswer(keyRowRead({ tag: "<img onerror=x>" }), LAID_OUT, true)).toEqual({
      ok: false,
    });
    expect(
      checkedAnswer({ ...keyRowRead(), ref: { node: -1, frame: "F" } }, LAID_OUT, false),
    ).toEqual({ ok: false });
    // A light-up is not a pick: it carries no read even when the host sent one.
    const lit = checkedAnswer(keyRowRead(), LAID_OUT, false);
    expect(lit.ok && "element" in lit).toBe(false);
  });
});
