import {
  ELEMENT_BUDGET,
  ELEMENT_STYLES,
  type PageElementQuestion,
  type PageElementRef,
  type PageElementStep,
} from "@shared/pageElement";
import type { HostBrowserPage, HostPageName } from "../host";
import { hideKeys, KEY_HIDDEN, keyStretches } from "../keyFormats";
import { bareElementUrl, holdsSecret, safeAttribute } from "./elementChecks";
import {
  fieldsFromSnapshot,
  keyRanges,
  type PageSize,
  type PageSnapshot,
  type TextStretch,
} from "./reading";

/**
 * Point at's Part of the page on one held picture (docs/task-browser.md, "Picking an element"):
 * the page as one snapshot read between the two equal layout keys the picture was taken between,
 * so the picture's covers, every part's box, its label, its read and the keys hidden in its words
 * all come from the one reading of the page the picture shows. Nothing here reads the page again;
 * the browser's own hit test and the name it reads are kept only where they agree with it.
 *
 * Nothing typed is read: a field, a list's choice or a part the page lets a person edit is never
 * walked into, and the snapshot's values of fields are never read. A frame is picked as one part.
 * The selector and path follow Orca's element grab (stablyai/orca,
 * `src/main/browser/element-grab/grab-guest-element-context-script.ts`, MIT, copyright Lovecast
 * Inc.; its notice is in NOTICE), read here from the held elements rather than in the page.
 */

/** The computed styles the hold reads, `display` first: a pick's, then whether a part takes typing. */
export const HELD_STYLES = [...ELEMENT_STYLES, "-webkit-user-modify"] as const;
const EDITING = ELEMENT_STYLES.length;

const NOT_PICKED = new Set([
  "HTML",
  "BODY",
  "HEAD",
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "LINK",
  "META",
]);
const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "LINK", "META", "HEAD"]);
const VOID = new Set([
  "AREA",
  "BASE",
  "BR",
  "COL",
  "EMBED",
  "HR",
  "IMG",
  "INPUT",
  "SOURCE",
  "TRACK",
  "WBR",
]);
const FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const TYPED_ROLES = new Set(["textbox", "searchbox", "spinbutton", "combobox"]);
/** The attributes a name the browser reads from one may come from, none of which a person types. */
const NAMING_ATTRIBUTES = new Set(["aria-label", "title", "alt", "placeholder"]);
/** How deep a pick's HTML goes, and how many texts a part's words read at most. */
const HTML_DEPTH = 12;
const WORDS_MOST = 4_000;
/** Where a key was hidden in a part's words while they are joined, before it reads `KEY_HIDDEN`. */
const HIDDEN = "";
/**
 * The fewest characters of a key the page shows that an attribute's value is hidden for: fewer
 * hold too little of one to use, and match the page's own words too often.
 */
const KEY_PIECE_LEAST = 8;

type Box = { x: number; y: number; width: number; height: number };
type Part = { tag: string; id?: string; classes: string[]; nth?: number };

const collapse = (words: string): string => words.replace(/\s+/g, " ").trim();
const cut = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);
/** Words with each hidden stretch read as `KEY_HIDDEN` once, however many texts it ran through. */
const shown = (words: string): string => words.replace(new RegExp(`${HIDDEN}+`, "g"), KEY_HIDDEN);
const escapeText = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** `CSS.escape`, as the CSS Object Model specifies it, for an id or class in a selector. */
function cssEscape(value: string): string {
  let out = "";
  const first = value.charCodeAt(0);
  for (let at = 0; at < value.length; at += 1) {
    const code = value.charCodeAt(at);
    const character = value.charAt(at);
    if (code === 0) out += "�";
    else if (
      (code >= 0x1 && code <= 0x1f) ||
      code === 0x7f ||
      (at === 0 && code >= 0x30 && code <= 0x39) ||
      (at === 1 && code >= 0x30 && code <= 0x39 && first === 0x2d)
    )
      out += `\\${code.toString(16)} `;
    else if (at === 0 && value.length === 1 && code === 0x2d) out += `\\${character}`;
    else if (code >= 0x80 || code === 0x2d || code === 0x5f || /[0-9A-Za-z]/.test(character))
      out += character;
    else out += `\\${character}`;
  }
  return out;
}

/** A class a page's build names by its content, which changes from one build to the next. */
const fleeting = (name: string): boolean =>
  /^css-[a-z0-9]+$/i.test(name) ||
  (/^[A-Za-z0-9_-]{12,}$/.test(name) && /\d/.test(name) && /[A-Z]/.test(name));

/**
 * One page as Point at holds it, from the snapshot read for its picture: the picture's covers,
 * and every answer an ask on that picture gets (`heldAnswer`).
 */
export class HeldPage {
  /** Where the picture is covered: each field, editable part, key and frame holding one. */
  readonly covers: Box[];
  private readonly strings: string[];
  private readonly document: NonNullable<PageSnapshot["documents"]>[number];
  private readonly names: number[];
  private readonly types: number[] | undefined;
  private readonly parents: number[];
  private readonly rowOf = new Map<number, number>();
  private readonly shadowed = new Set<number>();
  private readonly drawn = new Set<number>();
  private readonly keys: ReadonlyMap<number, readonly TextStretch[]>;
  private readonly shownKeys: readonly string[];
  private children?: number[][];
  private found?: Map<number, { document: number; node: number }>;

  constructor(
    private readonly snapshot: PageSnapshot,
    private readonly viewport: PageSize,
    covers: Box[],
    keys: ReadonlyMap<number, readonly TextStretch[]>,
    shownKeys: readonly string[],
  ) {
    this.covers = covers;
    this.keys = keys;
    this.shownKeys = shownKeys;
    this.strings = snapshot.strings ?? [];
    this.document = snapshot.documents?.[0] ?? {};
    const nodes = this.document.nodes ?? {};
    this.names = nodes.nodeName ?? [];
    this.types = nodes.nodeType;
    this.parents = nodes.parentIndex ?? [];
    (this.document.layout?.nodeIndex ?? []).forEach((node, row) => {
      this.rowOf.set(node, row);
    });
    for (const node of nodes.shadowRootType?.index ?? []) this.shadowed.add(node);
    for (const node of nodes.pseudoType?.index ?? []) this.drawn.add(node);
  }

  /** The frame the page's own document runs in, as a part's ref names it. */
  get frame(): string {
    return this.string(this.document.frameId);
  }

  /** The element the browser's hit test found at a point, as a person would pick it there. */
  at(point: { x: number; y: number }, hit: { node: number; frame: string }): number | undefined {
    let place = this.place(hit.node);
    if (!place || this.string(this.snapshot.documents?.[place.document]?.frameId) !== hit.frame)
      return undefined;
    // A part inside a frame is picked as the frame that shows it.
    while (place && place.document !== 0) place = this.ownerOf(place.document);
    if (!place) return undefined;
    let node: number | undefined = place.node;
    if (!this.element(node)) node = this.parentOf(node);
    if (node === undefined) return undefined;
    // What was typed into an editable part is picked as the whole part.
    let holder = node;
    for (let up = this.parentOf(node); up !== undefined; up = this.parentOf(up))
      if (this.typed(up)) holder = up;
    for (let at: number | undefined = holder; at !== undefined; at = this.parentOf(at)) {
      if (!this.pickable(at)) return undefined;
      const box = this.box(at);
      if (!box) continue;
      // The hit counts only where the held page drew that part: a page that moved since does not.
      const inside =
        point.x >= box.x - 1 &&
        point.x <= box.x + box.width + 1 &&
        point.y >= box.y - 1 &&
        point.y <= box.y + box.height + 1;
      return inside ? at : undefined;
    }
    return undefined;
  }

  /** The held element a ref names, where it is one a pick can take. */
  find(ref: PageElementRef): number | undefined {
    const place = this.place(ref.node);
    if (place?.document !== 0 || ref.frame !== this.frame) return undefined;
    return this.pickable(place.node) && this.box(place.node) ? place.node : undefined;
  }

  /** The element a step from another leads to, among the ones the picture shows. */
  step(from: number, step: PageElementStep): number | undefined {
    const ready = (node: number) => this.pickable(node) && this.box(node) !== undefined;
    if (step === "parent") {
      for (let up = this.parentOf(from); up !== undefined; up = this.parentOf(up)) {
        if (!this.pickable(up)) return undefined;
        if (this.box(up)) return up;
      }
      return undefined;
    }
    if (step === "child") {
      if (this.typed(from)) return undefined;
      return this.kids(from).find((kid) => this.element(kid) && ready(kid));
    }
    const parent = this.parents[from] ?? -1;
    if (parent < 0) return undefined;
    const siblings = this.kids(parent).filter(
      (kid) => this.element(kid) && this.shadowed.has(kid) === this.shadowed.has(from),
    );
    const at = siblings.indexOf(from);
    const order = step === "next" ? siblings.slice(at + 1) : siblings.slice(0, at).reverse();
    return order.find(ready);
  }

  /** The part's ref, the part of it the picture shows and its short label; none for no part. */
  part(node: number): { ref: PageElementRef; box: Box; label: string } | undefined {
    const box = this.box(node);
    const id = this.document.nodes?.backendNodeId?.[node];
    if (!box || id === undefined) return undefined;
    return { ref: { node: id, frame: this.frame }, box, label: this.label(node) };
  }

  /**
   * A pick's read of an element, all of it from the hold but the role and name the browser read
   * (`nameOf`), checked against it. The core's checks read it again (`elementChecks.ts`).
   */
  read(node: number, named: HostPageName | null): Record<string, unknown> {
    const styles: Record<string, string> = {};
    const row = this.rowOf.get(node);
    ELEMENT_STYLES.forEach((name, at) => {
      const value = row === undefined ? "" : this.string(this.document.layout?.styles?.[row]?.[at]);
      if (value) styles[name] = cut(value, ELEMENT_BUDGET.style + 1);
    });
    return {
      tag: this.tag(node).toLowerCase(),
      selector: this.selector(node),
      path: this.path(node),
      html: this.html(node),
      text: this.words([node]).shown,
      role: named?.role ?? "",
      name: this.name(node, named),
      box: this.box(node),
      styles,
    };
  }

  private string(index: number | undefined): string {
    return index === undefined || index < 0 ? "" : (this.strings[index] ?? "");
  }

  private tag(node: number): string {
    return this.string(this.names[node]).toUpperCase();
  }

  private text(node: number): boolean {
    return (this.types?.[node] ?? (this.tag(node) === "#TEXT" ? 3 : 0)) === 3;
  }

  private element(node: number): boolean {
    const name = this.tag(node);
    const type = this.types?.[node] ?? (name.startsWith("#") || name.startsWith("::") ? 0 : 1);
    return type === 1 && !this.drawn.has(node);
  }

  private pickable(node: number): boolean {
    return this.element(node) && !NOT_PICKED.has(this.tag(node));
  }

  private parentOf(node: number): number | undefined {
    const parent = this.parents[node] ?? -1;
    return parent >= 0 && this.element(parent) ? parent : undefined;
  }

  private kids(node: number): number[] {
    if (!this.children) {
      const children: number[][] = [];
      this.parents.forEach((parent, child) => {
        if (parent < 0) return;
        const kids = children[parent] ?? [];
        kids.push(child);
        children[parent] = kids;
      });
      this.children = children;
    }
    return this.children[node] ?? [];
  }

  private attributes(node: number): [string, string][] {
    const pairs = this.document.nodes?.attributes?.[node] ?? [];
    const out: [string, string][] = [];
    for (let at = 0; at + 1 < pairs.length; at += 2)
      out.push([this.string(pairs[at]).toLowerCase(), this.string(pairs[at + 1])]);
    return out;
  }

  private attribute(node: number, name: string): string | undefined {
    const pairs = this.document.nodes?.attributes?.[node] ?? [];
    for (let at = 0; at + 1 < pairs.length; at += 2)
      if (this.string(pairs[at]).toLowerCase() === name) return this.string(pairs[at + 1]);
    return undefined;
  }

  private style(node: number, at: number): string {
    const row = this.rowOf.get(node);
    return row === undefined ? "" : this.string(this.document.layout?.styles?.[row]?.[at]);
  }

  /** Whether a person types into the element or chooses in it: a field, an editable part, a typing role. */
  private typed(node: number): boolean {
    if (FIELDS.has(this.tag(node))) return true;
    const editable = this.attribute(node, "contenteditable");
    if (editable !== undefined && editable.toLowerCase() !== "false") return true;
    const role = this.attribute(node, "role")?.toLowerCase();
    if (role && TYPED_ROLES.has(role)) return true;
    // An editable part's descendants, and a page made editable whole, read as written to.
    return this.style(node, EDITING).startsWith("read-write");
  }

  /** The part of an element the picture shows, in the viewport's pixels; none where it shows none. */
  private box(node: number): Box | undefined {
    const row = this.rowOf.get(node);
    const bounds = row === undefined ? undefined : this.document.layout?.bounds?.[row];
    if (!bounds || bounds.length < 4) return undefined;
    const [x = 0, y = 0, width = 0, height = 0] = bounds;
    const left = Math.max(0, x - (this.document.scrollOffsetX ?? 0));
    const top = Math.max(0, y - (this.document.scrollOffsetY ?? 0));
    const right = Math.min(this.viewport.width, x - (this.document.scrollOffsetX ?? 0) + width);
    const bottom = Math.min(this.viewport.height, y - (this.document.scrollOffsetY ?? 0) + height);
    if (right - left < 1 || bottom - top < 1) return undefined;
    return { x: left, y: top, width: right - left, height: bottom - top };
  }

  /** Where the browser's own number for a node sits: which document of the snapshot, which node. */
  private place(id: number): { document: number; node: number } | undefined {
    if (!this.found) {
      const found = new Map<number, { document: number; node: number }>();
      (this.snapshot.documents ?? []).forEach((document, at) => {
        document.nodes?.backendNodeId?.forEach((each, node) => {
          found.set(each, { document: at, node });
        });
      });
      this.found = found;
    }
    return this.found.get(id);
  }

  /** The frame element that shows a document of the snapshot. */
  private ownerOf(shown: number): { document: number; node: number } | undefined {
    const documents = this.snapshot.documents ?? [];
    for (let at = 0; at < documents.length; at += 1) {
      const owners = documents[at]?.nodes?.contentDocumentIndex;
      const index = owners?.value?.indexOf(shown) ?? -1;
      const node = index >= 0 ? owners?.index?.[index] : undefined;
      if (node !== undefined) return { document: at, node };
    }
    return undefined;
  }

  private steady(node: number, most: number): string[] {
    const out: string[] = [];
    for (const name of (this.attribute(node, "class") ?? "").split(/\s+/)) {
      if (out.length >= most) break;
      if (!name || name.length > 60 || holdsSecret(name) || this.keyed(name) || fleeting(name))
        continue;
      out.push(name);
    }
    return out;
  }

  private ownId(node: number): string | undefined {
    const id = this.attribute(node, "id");
    return id && !holdsSecret(id) && !this.keyed(id) ? id : undefined;
  }

  /** The part's short label, as tag, id and steady classes. */
  private label(node: number): string {
    const id = this.ownId(node);
    const classes = this.steady(node, 2).map((name) => `.${name}`);
    return cut(
      `${this.tag(node).toLowerCase()}${id ? `#${cut(id, 60)}` : ""}${classes.join("")}`,
      160,
    );
  }

  /** Which of its parent's elements of its own tag it is, from one, in its own tree. */
  private ofType(node: number): { index: number; alone: boolean } {
    const parent = this.parents[node] ?? -1;
    const same = (parent >= 0 ? this.kids(parent) : [node]).filter(
      (kid) =>
        this.element(kid) &&
        this.tag(kid) === this.tag(node) &&
        this.shadowed.has(kid) === this.shadowed.has(node),
    );
    return { index: same.indexOf(node) + 1, alone: same.length === 1 };
  }

  private matches(node: number, part: Part): boolean {
    if (!this.element(node) || this.shadowed.has(node)) return false;
    if (this.tag(node).toLowerCase() !== part.tag) return false;
    if (part.id !== undefined && this.attribute(node, "id") !== part.id) return false;
    const classes = (this.attribute(node, "class") ?? "").split(/\s+/);
    if (!part.classes.every((name) => classes.includes(name))) return false;
    return part.nth === undefined || this.ofType(node).index === part.nth;
  }

  /** Whether an element is one a selector of parts joined by `>` finds. */
  private chain(node: number, parts: readonly Part[]): boolean {
    let at: number | undefined = node;
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      const part = parts[index];
      if (at === undefined || !part || !this.matches(at, part)) return false;
      at = this.parentOf(at);
    }
    return true;
  }

  /** The elements of the page's own tree a selector finds. */
  private finding(parts: readonly Part[]): number[] {
    const out: number[] = [];
    for (let node = 0; node < this.names.length && out.length < 2; node += 1)
      if (this.chain(node, parts)) out.push(node);
    return out;
  }

  /**
   * The shortest selector of the part and its ancestors that finds it alone in the page's own
   * tree, as Orca builds one; none for a part inside a shadow tree, which a selector from the
   * document cannot reach, or one no selector finds alone, whose path says where it is.
   */
  private selector(node: number): string {
    if (this.shadowed.has(node)) return "";
    const write = (part: Part) =>
      `${part.tag}${part.id !== undefined ? `#${cssEscape(part.id)}` : ""}${part.classes
        .map((name) => `.${cssEscape(name)}`)
        .join("")}${part.nth !== undefined ? `:nth-of-type(${part.nth})` : ""}`;
    const parts: Part[] = [];
    for (
      let at: number | undefined = node;
      at !== undefined && this.tag(at) !== "BODY" && parts.length < 10;
      at = this.parentOf(at)
    ) {
      const id = this.ownId(at);
      let part: Part =
        id !== undefined
          ? { tag: this.tag(at).toLowerCase(), id, classes: [] }
          : { tag: this.tag(at).toLowerCase(), classes: this.steady(at, 2) };
      if (this.finding([part, ...parts]).length !== 1) {
        const { index, alone } = this.ofType(at);
        if (!alone || index > 1) part = { ...part, nth: index };
      }
      parts.unshift(part);
      const found = this.finding(parts);
      if (found.length === 1 && found[0] === node) return cut(parts.map(write).join(" > "), 701);
    }
    return "";
  }

  /** The part's place among its ancestors, by each one's id, label, role or class, as Orca's. */
  private path(node: number): string {
    const parts: string[] = [];
    for (
      let at: number | undefined = node;
      at !== undefined && parts.length < 6;
      at = this.parentOf(at)
    ) {
      const tag = this.tag(at).toLowerCase();
      if (tag === "html" || tag === "body") break;
      const id = this.ownId(at);
      const aria = this.attribute(at, "aria-label");
      const role = this.attribute(at, "role");
      const classes = this.steady(at, 1);
      let label = tag;
      if (id !== undefined) label = `#${cssEscape(id)}`;
      else if (aria && !holdsSecret(aria) && !this.keyed(aria))
        label = `${tag}[aria-label="${cut(aria, 40).replace(/"/g, '\\"')}"]`;
      else if (role && !holdsSecret(role) && !this.keyed(role))
        label = `${tag}[role="${cut(role, 30).replace(/"/g, '\\"')}"]`;
      else if (classes[0]) label = `.${cssEscape(classes[0])}`;
      parts.unshift(label);
    }
    return cut(parts.join(" > "), ELEMENT_BUDGET.path + 1);
  }

  /** A text's words as the page lays them out, and with each key in them marked hidden. */
  private laid(node: number): { plain: string; hidden: string } | undefined {
    const row = this.rowOf.get(node);
    const plain = row === undefined ? "" : this.string(this.document.layout?.text?.[row]);
    if (!plain) return undefined;
    let hidden = "";
    let at = 0;
    for (const { from, to } of this.keys.get(node) ?? []) {
      hidden += plain.slice(at, from) + HIDDEN;
      at = to;
    }
    return { plain, hidden: hidden + plain.slice(at) };
  }

  /** Whatever a line of words cannot run on through: a field, a picture or a line break. */
  private breaks(node: number): boolean {
    const tag = this.tag(node);
    return this.typed(node) || tag === "SVG" || (VOID.has(tag) && tag !== "WBR");
  }

  /** The element words run on in: the nearest one around a text not laid out inline. */
  private lineOf(node: number): number {
    let holder = this.parents[node] ?? -1;
    while (holder >= 0) {
      const display = this.rowOf.has(holder) ? this.style(holder, 0) : "contents";
      if (display !== "inline" && display !== "contents") break;
      holder = this.parents[holder] ?? -1;
    }
    return holder;
  }

  /**
   * The words parts lay out, in order, joined as the page draws them: texts in one line run on,
   * others apart, and parts apart. `plain` as drawn, `shown` with each key hidden, read where the
   * covers read them (`keyRanges`). A field, a part a person edits, a picture or a script is never
   * read into; a part that is one reads no words.
   */
  private words(roots: readonly number[]): { plain: string; shown: string } {
    let plain = "";
    let hidden = "";
    let count = 0;
    for (const root of roots) {
      const texts: (number | null)[] = [];
      const walk = (node: number) => {
        if (count > WORDS_MOST) return;
        count += 1;
        if (this.text(node)) {
          if (this.laid(node)) texts.push(node);
          return;
        }
        if (!this.element(node) || SKIP.has(this.tag(node))) return;
        if (node !== root && this.breaks(node)) {
          texts.push(null);
          return;
        }
        if (this.typed(node) || this.tag(node) === "SVG") return;
        for (const kid of this.kids(node)) walk(kid);
      };
      walk(root);
      let line: number | null = null;
      plain += " ";
      hidden += " ";
      for (const text of texts) {
        const words = text === null ? undefined : this.laid(text);
        if (text === null || !words) {
          line = null;
          continue;
        }
        const holder = this.lineOf(text);
        const between = holder === line ? "" : " ";
        plain += between + words.plain;
        hidden += between + words.hidden;
        line = holder;
      }
    }
    return { plain: collapse(plain), shown: shown(collapse(hidden)) };
  }

  /**
   * The name the browser read, kept only where the hold spells the same words from the source the
   * browser named: the part's own `aria-label`, `title`, `alt` or `placeholder`; the words of the
   * parts its `aria-labelledby` or labels name; or its own words. Those words are what is kept,
   * with each key hidden as the covers hide it; any other source, a name they do not spell, or a
   * name holding a secret's name is left out.
   */
  private name(node: number, named: HostPageName | null): string {
    const wanted = collapse(named?.name ?? "");
    const source = named?.source;
    if (!wanted || !source) return "";
    if (source.type === "attribute" || source.type === "placeholder") {
      if (!source.attribute || !NAMING_ATTRIBUTES.has(source.attribute)) return "";
      const value = collapse(this.attribute(node, source.attribute) ?? "");
      return value === wanted && !holdsSecret(value) ? this.unkeyed(value) : "";
    }
    let parts: (number | undefined)[];
    if (source.type === "contents") parts = [node];
    else if (source.type === "relatedElement") {
      parts = (source.related ?? []).map((id) => {
        const place = this.place(id);
        return place?.document === 0 && this.element(place.node) ? place.node : undefined;
      });
    } else return "";
    if (parts.length === 0 || parts.some((part) => part === undefined)) return "";
    const words = this.words(parts as number[]);
    return words.plain === wanted && !holdsSecret(words.shown) ? words.shown : "";
  }

  /**
   * An attribute's value with each key in it hidden: one whole (`keyStretches`, as `hideKeys`
   * finds it), and each run of `KEY_PIECE_LEAST` characters or more of a key the page's words
   * show, which the covers and the part's words hide as a key, so a value holding only a piece of
   * one hides that piece as well. Both are found in the value as it is before either is hidden: a
   * piece hidden first could take another key's prefix and leave the rest of it unfound.
   */
  private unkeyed(value: string): string {
    if (this.shownKeys.length === 0) return hideKeys(value);
    const hidden = new Array<boolean>(value.length).fill(false);
    for (const { from, to } of keyStretches(value)) hidden.fill(true, from, to);
    for (const key of this.shownKeys) {
      for (let at = 0; at + KEY_PIECE_LEAST <= value.length; ) {
        if (!key.includes(value.slice(at, at + KEY_PIECE_LEAST))) {
          at += 1;
          continue;
        }
        let end = at + KEY_PIECE_LEAST;
        while (end < value.length && key.includes(value.slice(at, end + 1))) end += 1;
        hidden.fill(true, at, end);
        at = end;
      }
    }
    let out = "";
    for (let at = 0; at < value.length; at += 1) out += hidden[at] ? HIDDEN : value.charAt(at);
    return shown(out);
  }

  /** Whether an attribute's value holds a key, or a piece of one the page shows (`unkeyed`). */
  private keyed(value: string): boolean {
    return this.unkeyed(value) !== value;
  }

  /** An attribute as a pick's HTML carries it, its address taken from the page's own base first. */
  private attributeHtml(name: string, value: string): string {
    let kept = value;
    if ((name === "href" || name === "src" || name === "action") && value) {
      try {
        kept = bareElementUrl(new URL(value, this.string(this.document.baseURL)).href);
      } catch {
        kept = "";
      }
    }
    const checked = safeAttribute(name, kept);
    if (checked === undefined) return "";
    const safe = this.unkeyed(checked);
    return ` ${name}="${safe.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}"`;
  }

  /**
   * The part's HTML with safe attributes only and the words the page lays out, each key hidden,
   * never walking into a field, an editable part, a picture or a script.
   */
  private html(root: number): string {
    const out: string[] = [];
    let size = 0;
    const put = (text: string) => {
      out.push(text);
      size += text.length;
    };
    const walk = (node: number, depth: number) => {
      if (size > ELEMENT_BUDGET.html) return;
      if (this.text(node)) {
        const words = this.laid(node);
        const each = words ? words.hidden.replace(/\s+/g, " ") : "";
        if (each.trim()) put(shown(escapeText(each)));
        return;
      }
      if (!this.element(node)) return;
      const tag = this.tag(node).toLowerCase();
      if (SKIP.has(tag.toUpperCase()) || !/^[a-z][a-z0-9-]*$/.test(tag)) return;
      put(
        `<${tag}${this.attributes(node)
          .map(([name, value]) => this.attributeHtml(name, value))
          .join("")}>`,
      );
      if (VOID.has(tag.toUpperCase())) return;
      if (!this.typed(node) && tag !== "svg" && depth < HTML_DEPTH) {
        for (const kid of this.kids(node)) {
          if (size > ELEMENT_BUDGET.html) break;
          walk(kid, depth + 1);
        }
      }
      put(`</${tag}>`);
    };
    walk(root, 0);
    return out.join("");
  }
}

/**
 * The page held from one snapshot, at the size its picture is laid out at; none where the
 * snapshot carries no laid-out document or its covers cannot be read whole (`fieldsFromSnapshot`),
 * so no part of it is offered.
 */
export function holdPage(snapshot: PageSnapshot, viewport: PageSize): HeldPage | null {
  const root = snapshot.documents?.[0];
  if (!root?.nodes?.nodeName || !root.layout?.nodeIndex || !root.nodes.backendNodeId) return null;
  const keys = new Map<number, Map<number, TextStretch[]>>();
  const keysOf = (at: number) => {
    let each = keys.get(at);
    if (!each) {
      each = keyRanges(snapshot, at);
      keys.set(at, each);
    }
    return each;
  };
  const covers = fieldsFromSnapshot(snapshot, viewport, keysOf, EDITING);
  if (!covers) return null;
  const shownKeys = new Set<string>();
  for (const each of keys.values())
    for (const stretches of each.values())
      for (const { key } of stretches) if (key.length >= KEY_PIECE_LEAST) shownKeys.add(key);
  const held = new HeldPage(snapshot, viewport, covers, keysOf(0), [...shownKeys]);
  return held.frame ? held : null;
}

/**
 * What an ask on a held picture answers: the part under a point, a step from one, or a pick's
 * read, from the hold, with the browser's hit test, name and React read the one live reads. Null
 * where the hold has no such part.
 */
export async function heldAnswer(
  held: HeldPage,
  page: Pick<HostBrowserPage, "nodeAt" | "nameOf" | "reactOf">,
  ask: PageElementQuestion,
): Promise<Record<string, unknown> | null> {
  let node: number | undefined;
  if ("at" in ask) {
    const hit = await page.nodeAt?.(ask.at);
    node = hit ? held.at(ask.at, hit) : undefined;
  } else if ("step" in ask) {
    const from = held.find(ask.from);
    node = from === undefined ? undefined : held.step(from, ask.step);
  } else node = held.find(ask.pick);
  const part = node === undefined ? undefined : held.part(node);
  if (node === undefined || !part) return null;
  if (!("pick" in ask)) return part;
  const named = (await page.nameOf?.(part.ref.node)) ?? null;
  const react = (await page.reactOf?.(part.ref.node)) ?? {};
  return { ...part, element: { ...held.read(node, named), ...react } };
}
