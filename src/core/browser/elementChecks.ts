import {
  ELEMENT_BUDGET,
  ELEMENT_SAFE_ATTRIBUTE_NAMES,
  ELEMENT_SECRET_PATTERNS,
  ELEMENT_STYLES,
  ELEMENT_VALUE_ATTRIBUTE_NAMES,
  type PageBox,
  type PageElement,
  type PageElementAnswer,
  REDACTED,
  TRUNCATED,
} from "@shared/pageElement";
import { hideKeys, KEY_HIDDEN, keyStretches } from "../keyFormats";

/**
 * The core's check of what the host read of a page element for Point at's Part of the page
 * (docs/task-browser.md, "Picking an element"), before it reaches any view, note or crewmate.
 * The host's read already keeps to these rules inside the page; the page's own words are
 * still untrusted, so every part is checked again here, as Orca's main process checks its
 * guest's (stablyai/orca, `src/main/browser/element-grab/browser-grab-payload.ts`, MIT,
 * copyright Lovecast Inc.; its notice is in NOTICE).
 *
 * Beyond Orca's checks, a key in a format a service issues reads hidden in every part, as a
 * signed-in page's words do for its crewmate (`hideKeys`), a key the part shows only a piece of
 * or the page styles in parts too (`ownKeys`), and an address in an attribute loses its user,
 * password, query and fragment wherever it is.
 */

const SAFE_URL_PROTOCOLS = new Set(["http:", "https:", "file:"]);

type Record_ = Record<string, unknown>;

const isRecord = (value: unknown): value is Record_ =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** At most `max` characters, never splitting a character in two, ending in `TRUNCATED` when cut. */
function clampText(value: unknown, max: number): string {
  const text = typeof value === "string" ? value : "";
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? max - 1 : max;
  return `${text.slice(0, end)}${TRUNCATED}`;
}

/** Whether a value holds a credential-shaped name (`ELEMENT_SECRET_PATTERNS`). */
function holdsSecret(value: string): boolean {
  const lower = value.toLowerCase();
  return ELEMENT_SECRET_PATTERNS.some((pattern) => lower.includes(pattern));
}

/** An address without its user, password, query and fragment, or nothing for one that is not on the web or a file. */
function bareElementUrl(value: string): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.protocol === "about:") return url.href === "about:blank" ? "about:blank" : "";
    if (!SAFE_URL_PROTOCOLS.has(url.protocol)) return "";
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return "";
  }
}

/** Words the page wrote: keys hidden, then cut to the budget. */
const words = (value: unknown, max: number): string =>
  clampText(hideKeys(typeof value === "string" ? value : ""), max);

/** The most of the line around a part the core reads, as the host's read cuts it. */
const LINE = 1024;

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [];

/**
 * The part's words with every key in them hidden, read with the texts laid out in its line just
 * before and after it (`around` on the host's read), which go no further: a key the part shows
 * only a piece of, or that the page styles in parts, reads `KEY_HIDDEN` once where the part shows
 * it. A key may start or end wherever one text the line lays out meets the next, the part's own
 * (`runs`) included, since joined to the word before it a key's first text no longer starts a
 * word. Also the pieces of keys the part's words held, for the HTML and the name, and where each
 * starts and ends in them. The host reads the words from the texts its HTML holds, so every key
 * there is found before the words are cut.
 */
function ownKeys(
  text: string,
  around: unknown,
  runs: unknown,
): { shown: string; pieces: string[]; stretches: { from: number; to: number }[] } {
  const line = isRecord(around) ? around : {};
  let joined = "";
  const edges = new Set<number>();
  const add = (each: string) => {
    edges.add(joined.length);
    joined += each;
    edges.add(joined.length);
  };
  const before: string[] = [];
  let reach = 0;
  for (const each of texts(line.before).reverse()) {
    if (reach >= LINE) break;
    reach += each.length;
    before.unshift(each);
  }
  before.forEach(add);
  const start = joined.length;
  add(text);
  let cursor = 0;
  for (const run of texts(runs)) {
    const at = run ? text.indexOf(run, cursor) : -1;
    if (at < 0) break;
    edges.add(start + at);
    edges.add(start + at + run.length);
    cursor = at + run.length;
  }
  const end = joined.length;
  reach = 0;
  for (const each of texts(line.after)) {
    if (reach >= LINE) break;
    reach += each.length;
    add(each);
  }
  let shown = "";
  let at = start;
  const pieces: string[] = [];
  const stretches: { from: number; to: number }[] = [];
  for (const { from, to } of keyStretches(joined, edges)) {
    const first = Math.max(from, start);
    const last = Math.min(to, end);
    if (first >= last) continue;
    shown += text.slice(at - start, first - start) + KEY_HIDDEN;
    pieces.push(text.slice(first - start, last - start));
    stretches.push({ from: first - start, to: last - start });
    at = last;
  }
  return { shown: shown + text.slice(at - start), pieces, stretches };
}

/** Words with each stretch marked in `hidden` read as `KEY_HIDDEN` once. */
function masked(words: string, hidden: Uint8Array): string {
  let out = "";
  for (let at = 0; at < words.length; at += 1) {
    if (!hidden[at]) out += words[at];
    else if (at === 0 || !hidden[at - 1]) out += KEY_HIDDEN;
  }
  return out;
}

/**
 * The pick's name with every key in it hidden (`naming` on the host's read: each way the name
 * was read). A name joined from parts' words (the part's own, what its `aria-labelledby` names
 * or its labels) hides each key those parts show a piece of, read in each part's own line, at its
 * place in the name; a name an attribute gives hides each piece of a key the part's own words
 * show, wherever it occurs there. A name the ways it was read do not spell is left out.
 */
function nameShown(name: string, naming: unknown, pieces: readonly string[]): string {
  const ways = Array.isArray(naming) ? naming : [];
  if (!name || ways.length === 0) return "";
  const hidden = new Uint8Array(name.length);
  for (const way of ways) {
    if (!Array.isArray(way)) {
      for (const piece of pieces) {
        for (let at = name.indexOf(piece); piece && at >= 0; at = name.indexOf(piece, at + 1))
          hidden.fill(1, at, at + piece.length);
      }
      continue;
    }
    let words = "";
    for (const part of way.filter(isRecord)) {
      const text = typeof part.text === "string" ? part.text : "";
      if (!text) continue;
      if (words) words += " ";
      for (const { from, to } of ownKeys(text, part.around, part.runs).stretches)
        hidden.fill(1, words.length + from, words.length + to);
      words += text;
    }
    if (!words.startsWith(name)) return "";
  }
  return masked(name, hidden);
}

/**
 * The pick's HTML with each piece of a key its words hold (`ownKeys`) hidden where it shows in
 * the texts between tags, read as one text: each text holding part of one reads `KEY_HIDDEN`.
 */
function htmlKeysHidden(html: string, pieces: readonly string[]): string {
  if (pieces.length === 0) return html;
  // Split round each tag, so the even parts are the texts between them in order.
  const parts = html.split(/(<[^<>]*>)/);
  const texts = parts.filter((_, index) => index % 2 === 0);
  const joined = texts.join("");
  const hidden = new Uint8Array(joined.length);
  for (const piece of pieces) {
    for (let at = joined.indexOf(piece); piece && at >= 0; at = joined.indexOf(piece, at + 1))
      hidden.fill(1, at, at + piece.length);
  }
  let start = 0;
  const shown = texts.map((each) => {
    let out = "";
    for (let at = 0; at < each.length; at += 1) {
      if (!hidden[start + at]) out += each[at];
      else if (at === 0 || !hidden[start + at - 1]) out += KEY_HIDDEN;
    }
    start += each.length;
    return out;
  });
  return parts.map((part, index) => (index % 2 === 0 ? (shown[index / 2] ?? "") : part)).join("");
}

/** A name or path read off the page's markup: `[redacted]` when it holds a secret's name. */
const metadata = (value: unknown, max: number): string => {
  const text = words(value, max);
  return text && holdsSecret(text) ? REDACTED : text;
};

/**
 * The selector the host checked finds the picked part alone, kept only whole: one cut, with a
 * key hidden in it or naming a secret would find something else, or nothing, so it is left out.
 */
const selectorOf = (value: unknown): string => {
  const selector = typeof value === "string" ? value : "";
  return selector.length <= ELEMENT_BUDGET.selector &&
    hideKeys(selector) === selector &&
    !holdsSecret(selector)
    ? selector
    : "";
};

const pixel = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;

function boxOf(value: unknown): PageBox | undefined {
  if (!isRecord(value)) return undefined;
  return {
    x: pixel(value.x),
    y: pixel(value.y),
    width: pixel(value.width),
    height: pixel(value.height),
  };
}

/** Only the styles a pick carries, each cut to its budget. */
function stylesOf(value: unknown): PageElement["styles"] {
  if (!isRecord(value)) return {};
  const styles: PageElement["styles"] = {};
  for (const name of ELEMENT_STYLES) {
    const style = value[name];
    if (typeof style === "string" && style) styles[name] = words(style, ELEMENT_BUDGET.style);
  }
  return styles;
}

/**
 * One attribute as a pick's HTML may carry it, or nothing for one that is not safe to carry
 * (`ELEMENT_SAFE_ATTRIBUTE_NAMES` and `aria-*` but a value's), as the host's read already keeps
 * them in the page.
 */
function safeAttribute(name: string, value: string): string | undefined {
  const lower = name.toLowerCase();
  if (!ELEMENT_SAFE_ATTRIBUTE_NAMES.has(lower) && !lower.startsWith("aria-")) return undefined;
  if (ELEMENT_VALUE_ATTRIBUTE_NAMES.has(lower)) return undefined;
  // An address loses its user, password, query and fragment first, where a token usually rides.
  const kept =
    (lower === "href" || lower === "src" || lower === "action") && value
      ? bareElementUrl(value)
      : value;
  if (holdsSecret(kept)) return REDACTED;
  return hideKeys(kept).slice(0, lower === "class" ? 200 : 500);
}

const unescapeAttribute = (value: string): string =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const escapeAttribute = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The pick's HTML with every tag's attributes checked again. The host's read writes each tag as
 * `<tag name="value">`, escaping `<`, `>` and quotes in text and values, so every `<` here opens a
 * tag it wrote; an attribute this does not read as `name="value"` is dropped.
 */
function checkedHtml(html: string): string {
  return html.replace(/<([a-z][a-z0-9-]*)([^<>]*)>/g, (_tag, name: string, rest: string) => {
    let kept = "";
    for (const [, attribute = "", value = ""] of rest.matchAll(/ ([^\s"=<>]+)="([^"]*)"/g)) {
      const safe = safeAttribute(attribute, unescapeAttribute(value));
      if (safe !== undefined) kept += ` ${attribute.toLowerCase()}="${escapeAttribute(safe)}"`;
    }
    return `<${name}${kept}>`;
  });
}

/**
 * The element's whole read, checked; nothing when it is not one. The HTML and the text are
 * the page's own words, so they are cut and their keys hidden, as Orca keeps them, and the
 * HTML's attributes are checked again; their typed parts were left out by the host's read.
 */
export function checkedElement(raw: unknown): PageElement | undefined {
  if (!isRecord(raw)) return undefined;
  const box = boxOf(raw.box);
  const tag = typeof raw.tag === "string" ? raw.tag.toLowerCase().slice(0, 50) : "";
  if (!box || !/^[a-z][a-z0-9-]*$/.test(tag)) return undefined;
  const react = metadata(raw.react, ELEMENT_BUDGET.react);
  const source = metadata(raw.source, ELEMENT_BUDGET.source);
  const own = ownKeys(typeof raw.text === "string" ? raw.text : "", raw.around, raw.runs);
  return {
    tag,
    selector: selectorOf(raw.selector),
    path: metadata(raw.path, ELEMENT_BUDGET.path),
    html: words(
      htmlKeysHidden(checkedHtml(typeof raw.html === "string" ? raw.html : ""), own.pieces),
      ELEMENT_BUDGET.html,
    ),
    text: words(own.shown, ELEMENT_BUDGET.text),
    role: metadata(raw.role, 64).slice(0, 64),
    name: words(
      nameShown(typeof raw.name === "string" ? raw.name : "", raw.naming, own.pieces),
      240,
    ).slice(0, 240),
    box,
    styles: stylesOf(raw.styles),
    ...(react ? { react } : {}),
    ...(source ? { source } : {}),
  };
}

/**
 * What the host answered for an ask, checked, with the size the page is laid out at: the
 * element's number and frame, its box, its label and, for a pick, its whole read. A pick whose
 * read does not check out answers nothing, so no note goes out without what it names.
 */
export function checkedAnswer(
  raw: unknown,
  size: { width: number; height: number },
  pick: boolean,
): PageElementAnswer {
  if (!isRecord(raw) || !isRecord(raw.ref)) return { ok: false };
  const { node, frame } = raw.ref;
  const box = boxOf(raw.box);
  if (
    typeof node !== "number" ||
    !Number.isInteger(node) ||
    node <= 0 ||
    typeof frame !== "string" ||
    frame.length === 0 ||
    frame.length > 64 ||
    !box
  )
    return { ok: false };
  const element = pick ? checkedElement(raw.element) : undefined;
  if (pick && !element) return { ok: false };
  return {
    ok: true,
    width: size.width,
    height: size.height,
    ref: { node, frame },
    box,
    label: metadata(raw.label, ELEMENT_BUDGET.label),
    ...(element ? { element } : {}),
  };
}
