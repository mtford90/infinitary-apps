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
import { hideKeys, hideKeysInRuns } from "../keyFormats";

/**
 * The core's check of what the host read of a page element for Point at's Part of the page
 * (docs/task-browser.md, "Picking an element"), before it reaches any view, note or crewmate.
 * The host's read already keeps to these rules inside the page; the page's own words are
 * still untrusted, so every part is checked again here, as Orca's main process checks its
 * guest's (stablyai/orca, `src/main/browser/element-grab/browser-grab-payload.ts`, MIT,
 * copyright Lovecast Inc.; its notice is in NOTICE).
 *
 * Beyond Orca's checks, a key in a format a service issues reads hidden in every part, as a
 * signed-in page's words do for its crewmate (`hideKeys`), a key the page draws across several
 * texts too (`hideKeysInRuns`), and an address in an attribute loses its user, password, query
 * and fragment wherever it is.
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

/**
 * Words the page drew in several texts, which the host's read joins with a space, as the text a
 * part holds and the name read from it are: a key drawn across texts is hidden too, any space
 * read as where one text may end.
 */
const drawnWords = (value: unknown, max: number): string => {
  const text = typeof value === "string" ? value : "";
  const runs = text.split(" ");
  const shown = hideKeysInRuns(runs);
  const changed = shown.some((run, index) => run !== runs[index]);
  return words(changed ? shown.filter(Boolean).join(" ") : text, max);
};

/** The pick's HTML with a key hidden where the page writes it across tags, as in one text. */
function htmlKeysHidden(html: string): string {
  // Split round each tag, so the even parts are the texts between them in order.
  const parts = html.split(/(<[^<>]*>)/);
  const texts = parts.filter((_, index) => index % 2 === 0);
  const shown = hideKeysInRuns(texts);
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
  return {
    tag,
    selector: selectorOf(raw.selector),
    path: metadata(raw.path, ELEMENT_BUDGET.path),
    html: words(
      htmlKeysHidden(checkedHtml(typeof raw.html === "string" ? raw.html : "")),
      ELEMENT_BUDGET.html,
    ),
    text: drawnWords(raw.text, ELEMENT_BUDGET.text),
    role: metadata(raw.role, 64).slice(0, 64),
    name: drawnWords(raw.name, 240).slice(0, 240),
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
