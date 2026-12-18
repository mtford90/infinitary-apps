import { cardBodyHtml } from "@shared/cardBodyMarkup";
import { FRAME_LINK_HREF_MAX } from "@shared/linkify";
import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { trustedAddressesIn } from "../../src/renderer/src/app/trustedOriginsState";

/**
 * An address a card body writes as words is a link (INF-7045, the captain:
 * "make sure all https urls in card bodies are clickable", after a Secrets
 * ask whose step "Open https://openrouter.ai/settings/keys and sign in."
 * showed the address as plain text). The body goes through the real bridge
 * script and frame document in a sandboxed frame, and the test plays the host
 * as a card's mount does: it answers `ready` with `keys` saying `addresses`,
 * then `tasks` naming a recorded task, and records what the frame posts. A panel's mount says no `addresses`, and
 * its words stay as written.
 */

const STEP = "Open https://openrouter.ai/settings/keys and sign in.";

const BODY = `
  <ol><li id="step">${STEP}</li></ol>
  <p id="tracked">Tracked at https://acme.atlassian.net/browse/INF-12 as INF-12.</p>
  <p>Run <code>curl https://openrouter.ai/api/v1/models</code> (see https://en.wikipedia.org/wiki/API_(disambiguation)).</p>
  <form><fieldset><legend>1. Which model?</legend>
    <label><input type="radio" name="model" value="neon"> Neon, listed at https://openrouter.ai/neon</label>
  </fieldset></form>
  <p>
    <a href="https://openrouter.ai/docs">https://openrouter.ai/docs</a>
    <button type="button">https://openrouter.ai/button</button>
    <details><summary>https://openrouter.ai/summary</summary>Folded</details>
    <svg viewBox="0 0 10 10"><text>https://openrouter.ai/drawing</text></svg>
    Public http://openrouter.ai/plain and openrouter.ai/bare stay words; http://localhost:5173/ opens here.
  </p>
  <p id="late"></p>`;

const LATE_WORDS =
  "setTimeout(function(){document.getElementById('late').textContent='Later: https://openrouter.ai/activity'},50);";

/** The content policy's hash of an inline script, as the host allows a card's own script. */
async function scriptHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

type Heard = { type: string; href?: string; document?: string; press?: string };

function frameNamed(name: string): HTMLIFrameElement {
  const frame = document.querySelector<HTMLIFrameElement>(`iframe[name="${name}"]`);
  if (!frame) throw new Error(`No frame named ${name}`);
  return frame;
}

/** What the host says to the frame named `name`. */
function say(name: string, message: Record<string, unknown>): void {
  frameNamed(name).contentWindow?.postMessage({ fm: FRAME_BRIDGE_VERSION, ...message }, "*");
}

/** What the host says next to the frame named `name`: the trusted addresses of its body. */
function sayTrusted(name: string, addresses: string[]): void {
  say(name, { type: "trusted", addresses });
}

/** Mounts the body in a frame named `name`, the host saying `addresses` or not, and answers what the frame posts. */
async function mount(
  name: string,
  addresses: boolean,
  html = BODY,
  script = LATE_WORDS,
): Promise<Heard[]> {
  const frameDocument = buildFrameDocument({
    csp: frameCsp(script ? [await scriptHash(script)] : []),
    theme: "dark",
    style: "body{font:14px sans-serif;color:#ddd;background:#111}",
    html,
    ...(script ? { script } : {}),
  });
  const frame = document.createElement("iframe");
  frame.name = name;
  frame.title = name;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = "width:600px;height:400px;border:0";
  const heard: Heard[] = [];
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const data = event.data as Heard;
    heard.push(data);
    if (data.type !== "ready") return;
    frame.contentWindow?.postMessage(
      {
        fm: FRAME_BRIDGE_VERSION,
        type: "keys",
        pictures: true,
        escape: false,
        ...(addresses ? { addresses: true } : {}),
      },
      "*",
    );
    frame.contentWindow?.postMessage(
      { fm: FRAME_BRIDGE_VERSION, type: "tasks", keys: ["INF-12"] },
      "*",
    );
    frame.contentWindow?.postMessage(
      { fm: FRAME_BRIDGE_VERSION, type: "initialize", document: data.document },
      "*",
    );
  });
  frame.srcdoc = frameDocument;
  document.body.replaceChildren(frame);
  return heard;
}

/** Runs `read`, which closes over nothing, inside the frame named `name`. */
function inFrame<T, A = undefined>(
  name: string,
  read: (argument: A) => T,
  argument?: A,
): Promise<T> {
  return commands.evaluateInFrame(name, read.toString(), argument) as Promise<T>;
}

/** Each address the bridge linked, by its href and words, in the body's order. */
function linked(name: string) {
  return inFrame(name, () =>
    [...document.querySelectorAll("a[data-inf-address]")].map((link) => ({
      href: link.getAttribute("href"),
      words: link.textContent,
    })),
  );
}

test("a card body's addresses written as words become links whose press posts the address", async () => {
  const heard = await mount("addresses-card", true);
  const address = (href: string) => ({ href, words: href });
  await expect
    .poll(() => linked("addresses-card"))
    .toEqual([
      address("https://openrouter.ai/settings/keys"),
      address("https://acme.atlassian.net/browse/INF-12"),
      address("https://openrouter.ai/api/v1/models"),
      address("https://en.wikipedia.org/wiki/API_(disambiguation)"),
      address("https://openrouter.ai/neon"),
      address("http://localhost:5173/"),
      address("https://openrouter.ai/activity"),
    ]);
  // Linking moves no words: the step reads as written, its period outside the link.
  expect(
    await inFrame("addresses-card", () => {
      const step = document.getElementById("step");
      return { text: step?.textContent, after: step?.querySelector("a")?.nextSibling?.nodeValue };
    }),
  ).toEqual({ text: STEP, after: " and sign in." });
  // A recorded task's key inside an address stays part of it; the key in the words beside it links to the task.
  expect(
    await inFrame("addresses-card", () =>
      [...document.querySelectorAll("#tracked [data-inf-key]")].map((key) => key.textContent),
    ),
  ).toEqual(["INF-12"]);

  // A press on the step's address posts it as the host's link message.
  await inFrame("addresses-card", () =>
    document.querySelector<HTMLElement>('a[href="https://openrouter.ai/settings/keys"]')?.click(),
  );
  // A press on the address in a choice's label opens it and leaves the choice unpicked.
  const picked = await inFrame("addresses-card", () => {
    document.querySelector<HTMLElement>("label a[data-inf-address]")?.click();
    return document.querySelector<HTMLInputElement>('input[name="model"]')?.checked;
  });
  expect(picked).toBe(false);
  // One more trip into the frame gives a message a click posted time to reach the host.
  await inFrame("addresses-card", () => new Promise((done) => requestAnimationFrame(done)));
  expect(heard.filter((message) => message.type === "link").map((message) => message.href)).toEqual(
    ["https://openrouter.ai/settings/keys", "https://openrouter.ai/neon"],
  );
});

test("an address longer than the bridge can carry stays words (issue #699)", async () => {
  const head = "https://e.test/";
  const atCap = head + "a".repeat(FRAME_LINK_HREF_MAX - head.length);
  const past = `${atCap}b`;
  const labeled = `${past}c`;
  const html = `<p id="edge">${atCap}</p><p id="past">${past}</p><p><a id="labeled" href="${labeled}">Open the long report</a></p><p><a id="short" href="https://example.com/short">Open the short report</a></p>`;
  const heard = await mount("addresses-long", true, html, "");
  await expect.poll(() => linked("addresses-long")).toEqual([{ href: atCap, words: atCap }]);
  const drawn = await inFrame("addresses-long", () => ({
    past: document.getElementById("past")?.textContent,
    pastLink: document.querySelector("#past a") !== null,
    labeled: document.getElementById("labeled"),
    labeledWords: document.body.textContent?.includes("Open the long report"),
    shortHref: document.getElementById("short")?.getAttribute("href"),
  }));
  expect(drawn.past).toBe(past);
  expect(drawn.pastLink).toBe(false);
  expect(drawn.labeled).toBeNull();
  expect(drawn.labeledWords).toBe(true);
  expect(drawn.shortHref).toBe("https://example.com/short");
  await inFrame("addresses-long", () =>
    document.querySelector<HTMLElement>("a[href='https://example.com/short']")?.click(),
  );
  await inFrame("addresses-long", () => new Promise((done) => requestAnimationFrame(done)));
  expect(heard.filter((message) => message.type === "link").map((message) => message.href)).toEqual(
    ["https://example.com/short"],
  );
});

test("a panel's mount, which says no addresses, leaves its addresses as words", async () => {
  await mount("addresses-panel", false);
  await expect
    .poll(() =>
      inFrame("addresses-panel", () => document.getElementById("late")?.textContent ?? ""),
    )
    .toContain("https://openrouter.ai/activity");
  expect(await linked("addresses-panel")).toEqual([]);
});

const DECK = "http://deck.example.test:8473/INF-12/picks.html?board=Demo";

/** The ask for a trusted-address setting, and its approved plan's exact match: scheme, name and port. */
test("a card body names as trusted only the addresses it writes at a trusted origin", () => {
  expect(
    trustedAddressesIn(
      `<p>Deck: ${DECK}.</p><p>${DECK}</p>
       <p>http://deck.example.test:9000/ http://other.example.test:8473/
         http://someone@deck.example.test:8473/ http://sub.deck.example.test:8473/
         https://deck.example.test:8473/ http://localhost:5173/</p>
       <script>"http://deck.example.test:8473/script-only"</script>`,
      ["http://deck.example.test:8473"],
    ),
  ).toEqual([DECK]);
});

/** The review of that setting: a link follows the list while its card is up, and covers the whole address. */
test("a trusted address links whole, even where a task key had split it, and unlinks when trust ends", async () => {
  await mount("addresses-trusted", true, `<p id="deck">Deck: ${DECK}</p><p id="late"></p>`);
  const keys = () =>
    inFrame("addresses-trusted", () =>
      [...document.querySelectorAll("#deck [data-inf-key]")].map((key) => key.textContent),
    );
  const late = {
    href: "https://openrouter.ai/activity",
    words: "https://openrouter.ai/activity",
  };
  await expect.poll(keys).toEqual(["INF-12"]);

  sayTrusted("addresses-trusted", [DECK]);
  await expect.poll(() => linked("addresses-trusted")).toEqual([{ href: DECK, words: DECK }, late]);
  expect(await keys()).toEqual([]);

  sayTrusted("addresses-trusted", []);
  await expect.poll(() => linked("addresses-trusted")).toEqual([late]);
  expect(await keys()).toEqual(["INF-12"]);
});

/** The same ask: a plain-text body's address is the one the card draws, character for character. */
test("a plain-text body's trusted address keeps its exact words and address", async () => {
  const address = "http://deck.example.test:8473/a?x=1&amp;y=2";
  const body = `Deck: ${address} today`;
  const trusted = trustedAddressesIn(body, ["http://deck.example.test:8473"]);
  expect(trusted).toEqual([address]);
  await mount("addresses-plain", true, `${cardBodyHtml(body)}<p id="late"></p>`);
  await expect.poll(() => linked("addresses-plain")).toHaveLength(1);
  sayTrusted("addresses-plain", trusted);
  await expect
    .poll(async () => (await linked("addresses-plain"))[0])
    .toEqual({ href: address, words: address });
});

const PRESSED = `<p><a id="go" href="${DECK}">Go</a></p>
  <a id="aux" href="https://openrouter.ai/aux">Aux</a>
  <button id="other" type="button">Other</button><p id="late"></p>`;

/** Mounts one link and answers, for each `link` message so far, whether it carried the bridge's key. */
async function pressable(name: string) {
  const heard = await mount(name, true, PRESSED);
  await expect.poll(() => linked(name)).toHaveLength(1);
  const ready = heard.find((message) => message.type === "ready");
  const pressed = () =>
    heard
      .filter((message) => message.type === "link")
      .map((message) => message.press !== undefined && message.press === ready?.press);
  return { pressed, document: ready?.document ?? "" };
}

/** The captain's click rule for a trusted address: only a real press on the link itself counts. */
test("only a real press on a link sends it under the bridge's key", async () => {
  const { pressed } = await pressable("presses");
  // The browser's own mouse, which a page's script cannot make.
  const go = () => commands.clickWordsInFrame("presses", "#go", "Go");

  await go();
  await expect.poll(pressed).toEqual([true]);
  await userEvent.keyboard("{Enter}");
  await expect.poll(pressed).toEqual([true, true]);

  // A script's own click.
  await inFrame("presses", () => document.getElementById("go")?.click());
  await expect.poll(pressed).toEqual([true, true, false]);

  // A real press elsewhere whose handler clicks the link.
  await inFrame("presses", () => {
    const other = document.getElementById("other");
    if (other) other.onclick = () => document.getElementById("go")?.click();
  });
  await commands.clickWordsInFrame("presses", "#other", "Other");
  await expect.poll(pressed).toEqual([true, true, false, false]);

  // A real press the body cancels.
  await inFrame("presses", () => {
    document.getElementById("go")?.addEventListener("click", (e) => e.preventDefault(), {
      once: true,
    });
  });
  await go();
  await expect.poll(pressed).toEqual([true, true, false, false, false]);

  // A real press the body stops before it opens anything, then sends again itself.
  // The address comes off while it is stopped, so the browser follows nothing.
  await inFrame("presses", () => {
    const link = document.getElementById("go");
    link?.addEventListener(
      "click",
      (e) => {
        e.stopPropagation();
        Object.assign(window, { kept: { e, href: link.getAttribute("href") } });
        link.removeAttribute("href");
      },
      { once: true },
    );
  });
  await go();
  await inFrame("presses", () => {
    const { e, href } = (window as unknown as { kept: { e: Event; href: string } }).kept;
    const link = document.getElementById("go");
    link?.setAttribute("href", href);
    link?.dispatchEvent(e);
  });
  await expect.poll(pressed).toEqual([true, true, false, false, false, false]);

  // A real press whose handler clicks another link before the bridge hears it: each click stands alone.
  await inFrame("presses", () => {
    document
      .getElementById("go")
      ?.addEventListener("click", () => document.getElementById("aux")?.click(), { once: true });
  });
  await go();
  await expect.poll(pressed).toEqual([true, true, false, false, false, false, false, true]);

  // A real press whose address the body changes on the way.
  await inFrame("presses", () => {
    const link = document.getElementById("go");
    link?.addEventListener("click", () => link.setAttribute("href", "http://other.example.test/"), {
      once: true,
    });
  });
  await go();
  await expect.poll(pressed).toEqual([true, true, false, false, false, false, false, true, false]);
});

/** The same rule for the keyboard cursor's Enter, which reaches the frame as the window's message. */
test("the cursor's Enter counts as a press only when the window sent it", async () => {
  const { pressed, document: id } = await pressable("cursor");
  say("cursor", { type: "visual", document: id, on: true, mode: "cursor", top: 0, page: 300 });
  const enter = { type: "cursor-key", document: id, key: "Enter", top: 0, page: 300 };
  say("cursor", enter);
  await expect.poll(pressed).toEqual([true]);

  // The body's script builds the window's message itself, which the browser marks as no one's key.
  await inFrame(
    "cursor",
    (message: object) =>
      window.dispatchEvent(new MessageEvent("message", { data: message, source: window.parent })),
    { fm: FRAME_BRIDGE_VERSION, ...enter },
  );
  await expect.poll(pressed).toEqual([true, false]);

  // It posts the message to itself, after replacing what names the window's parent.
  await inFrame(
    "cursor",
    (message: object) => {
      Object.defineProperty(MessageEvent.prototype, "source", { get: () => window });
      Object.assign(window, { parent: window });
      window.postMessage(message, "*");
    },
    { fm: FRAME_BRIDGE_VERSION, ...enter },
  );
  // Time for the frame to hear it, and for what it sent to arrive.
  await inFrame("cursor", () => new Promise((done) => setTimeout(done, 100)));
  await new Promise((done) => setTimeout(done, 100));
  expect(pressed()).toEqual([true, false]);

  say("cursor", enter);
  await expect.poll(pressed).toEqual([true, false, true]);
});
