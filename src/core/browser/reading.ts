/**
 * Facts the host reads off a page and the core folds into the outline
 * (docs/task-browser.md, "What a crewmate reads"): a time element's
 * machine-readable time, a title tooltip, which elements the page's
 * window shows, a whole-page picture's width, and one noisy error a
 * signed-out page logs on its own.
 */

import { keyStretches } from "../keyFormats";
import type { BrowserNode } from "./outline";

/** One element's machine-readable time and title tooltip, keyed by the host's node id. */
export type PageMark = { datetime?: string; title?: string };

export function applyMarks(
  nodes: readonly BrowserNode[],
  marks: ReadonlyMap<number, PageMark>,
): BrowserNode[] {
  if (marks.size === 0) return [...nodes];
  return nodes.map((node) => {
    if (node.target === undefined) return node;
    const mark = marks.get(node.target);
    if (!mark) return node;
    return {
      ...node,
      properties: {
        ...node.properties,
        ...(mark.datetime ? { datetime: mark.datetime } : {}),
        ...(mark.title ? { title: mark.title } : {}),
      },
    };
  });
}

/**
 * The snapshot the host reads (`DOMSnapshot.captureSnapshot`): string
 * indexes, one attribute pair list per node. Only the fields the marks
 * need are read; the rest is ignored.
 */
export type PageSnapshot = {
  documents?: {
    nodes?: {
      /** The DOM's node type: 1 an element, 3 a text. */
      nodeType?: number[];
      nodeName?: number[];
      backendNodeId?: number[];
      attributes?: number[][];
      /** Index of each node's parent in this list, or -1 for a root. */
      parentIndex?: number[];
      /** A frame's own node, and the index in `documents` of the document it shows. */
      contentDocumentIndex?: { index?: number[]; value?: number[] };
      /** The nodes inside a shadow tree, with the kind of tree each is in. */
      shadowRootType?: { index?: number[]; value?: number[] };
      /** The nodes a style draws before or after an element, with which each is. */
      pseudoType?: { index?: number[]; value?: number[] };
    };
    /**
     * The laid-out nodes: each one's index in `nodes`, its box on the page, the words a
     * laid-out text shows, as drawn (-1 for none), and the computed styles the snapshot was asked
     * for, in that order (`display` for the field reader).
     */
    layout?: { nodeIndex?: number[]; bounds?: number[][]; text?: number[]; styles?: number[][] };
    /** How far the document is scrolled, in the page's own pixels. */
    scrollOffsetX?: number;
    scrollOffsetY?: number;
    /** The frame that shows the document, and the address its relative links start from. */
    frameId?: number;
    baseURL?: number;
  }[];
  strings?: string[];
};

export type PageSize = { width: number; height: number };

/**
 * A snapshot with its boxes and scroll in the page's own pixels. A windowed Chrome on a
 * high-density screen lays a page out at the screen's density even under a one-to-one device
 * metrics override, and its snapshot then gives layout boxes and scroll offsets in those device
 * pixels, while the page, its hit tests and its pictures keep its own (seen with Chrome 158 on a
 * Retina display: an element at 67,20 read as 134,40). `ratio` is the layout viewport's width
 * over the CSS layout viewport's (`Page.getLayoutMetrics`); at 1 the snapshot is returned as is.
 */
export function snapshotInPagePixels(snapshot: PageSnapshot, ratio: number): PageSnapshot {
  if (!(ratio > 0) || ratio === 1) return snapshot;
  return {
    ...snapshot,
    documents: snapshot.documents?.map((document) => ({
      ...document,
      ...(document.layout
        ? {
            layout: {
              ...document.layout,
              ...(document.layout.bounds
                ? { bounds: document.layout.bounds.map((box) => box.map((value) => value / ratio)) }
                : {}),
            },
          }
        : {}),
      ...(document.scrollOffsetX !== undefined
        ? { scrollOffsetX: document.scrollOffsetX / ratio }
        : {}),
      ...(document.scrollOffsetY !== undefined
        ? { scrollOffsetY: document.scrollOffsetY / ratio }
        : {}),
    })),
  };
}

/** How many device pixels the snapshot counts per page pixel, from the page's layout metrics. */
export function snapshotRatio(
  metrics:
    | { layoutViewport?: { clientWidth?: number }; cssLayoutViewport?: { clientWidth?: number } }
    | undefined,
): number {
  const device = metrics?.layoutViewport?.clientWidth;
  const own = metrics?.cssLayoutViewport?.clientWidth;
  return device && own ? device / own : 1;
}

export type PageScreen = {
  laidOut: Set<number>;
  onScreen: Set<number>;
  /** Where the window shows each element that has a size, from the window's top left. */
  boxes?: Map<number, { x: number; y: number; width: number; height: number }>;
};

/**
 * Which elements of the page's own document the window shows, from a page
 * snapshot: a laid-out element whose box meets the viewport once the
 * document's scroll is taken off. A frame's document is left out, since
 * the outline does not read it.
 */
export function screenFromSnapshot(snapshot: PageSnapshot, viewport: PageSize): PageScreen {
  const laidOut = new Set<number>();
  const onScreen = new Set<number>();
  const boxes = new Map<number, { x: number; y: number; width: number; height: number }>();
  const document = snapshot.documents?.[0];
  const ids = document?.nodes?.backendNodeId ?? [];
  const indexes = document?.layout?.nodeIndex ?? [];
  const bounds = document?.layout?.bounds ?? [];
  const left = document?.scrollOffsetX ?? 0;
  const top = document?.scrollOffsetY ?? 0;
  for (let at = 0; at < indexes.length; at += 1) {
    const id = ids[indexes[at] ?? -1];
    const box = bounds[at];
    if (id === undefined || !box || box.length < 4) continue;
    laidOut.add(id);
    const [x = 0, y = 0, width = 0, height = 0] = box;
    const meets =
      x - left < viewport.width &&
      x - left + width > 0 &&
      y - top < viewport.height &&
      y - top + height > 0;
    // An empty box meets the window only where it sits inside it.
    if (meets || (width === 0 && height === 0 && y - top >= 0 && y - top < viewport.height)) {
      onScreen.add(id);
    }
    if (meets && width > 0 && height > 0) boxes.set(id, { x: x - left, y: y - top, width, height });
  }
  return { laidOut, onScreen, boxes };
}

/** Elements a person types into, or chooses in, whatever they hold. */
const FIELD_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
/** Elements that show a document, or a plugin, of their own. */
const FRAME_TAGS = new Set(["IFRAME", "FRAME", "OBJECT", "EMBED", "FENCEDFRAME", "PORTAL"]);
/** How deep frames inside frames are read before one is taken to hold a field. */
const FRAME_DEPTH = 4;
/** Elements whose box breaks a line of words wherever they are laid out. */
const BREAK_TAGS = new Set(["BR", "HR", "IMG", "INPUT", "TEXTAREA", "SELECT", "BUTTON"]);

/**
 * Where a key shows in one text, from and to, in the words the page lays out for it, and the
 * whole key the stretch is part of, as the line of words it was found in spells it.
 */
export type TextStretch = { from: number; to: number; key: string };

/**
 * Where the texts of a document show a key or part of one (`keyStretches`), by text: each
 * stretch in the words the page lays out for it. Texts are read together where the page lays
 * them out as one line of words: one after another in the nearest element not laid out inline
 * (`display`), with nothing between them that breaks the line. So a key styled in parts is found
 * whole, and a key ends where its words do, never in the next block or control, and a key may
 * start or end where one text meets the next. A snapshot carrying no `display` reads each
 * element's texts as a line of their own. The one reading of keys both a picture's covers
 * (`fieldsFromSnapshot`) and Part of the page's words (`heldPage.ts`) take.
 */
export function keyRanges(snapshot: PageSnapshot, at: number): Map<number, TextStretch[]> {
  const strings = snapshot.strings ?? [];
  const document = snapshot.documents?.[at];
  const names = document?.nodes?.nodeName ?? [];
  const parents = document?.nodes?.parentIndex ?? [];
  const indexes = document?.layout?.nodeIndex ?? [];
  const rowOf = new Map(indexes.map((node, row) => [node, row]));
  /** A node's display; one with no box of its own lays out what it holds in its place. */
  const displayOf = (node: number): string => {
    const row = rowOf.get(node);
    return row === undefined ? "contents" : textAt(strings, document?.layout?.styles?.[row]?.[0]);
  };
  const lineOf = (node: number): number => {
    let holder = parents[node] ?? -1;
    while (holder >= 0 && ["inline", "contents"].includes(displayOf(holder)))
      holder = parents[holder] ?? -1;
    return holder;
  };
  const keyed = new Map<number, TextStretch[]>();
  let line: { holder: number; texts: number[]; words: string[] } | undefined;
  const read = () => {
    if (!line) return;
    const { texts, words } = line;
    const starts: number[] = [];
    let length = 0;
    for (const each of words) {
      starts.push(length);
      length += each.length;
    }
    const joined = words.join("");
    for (const { from, to } of keyStretches(joined, new Set([...starts, length]))) {
      const key = joined.slice(from, to);
      words.forEach((each, index) => {
        const start = starts[index] ?? 0;
        const first = Math.max(from, start) - start;
        const last = Math.min(to, start + each.length) - start;
        const text = texts[index];
        if (first >= last || text === undefined) return;
        const stretches = keyed.get(text) ?? [];
        stretches.push({ from: first, to: last, key });
        keyed.set(text, stretches);
      });
    }
    line = undefined;
  };
  for (let row = 0; row < indexes.length; row += 1) {
    const node = indexes[row] ?? -1;
    const name = textAt(strings, names[node]);
    if (name === "#text") {
      const words = textAt(strings, document?.layout?.text?.[row]);
      if (!words) continue;
      const holder = lineOf(node);
      if (line?.holder !== holder) read();
      line ??= { holder, texts: [], words: [] };
      line.texts.push(node);
      line.words.push(words);
    } else if (displayOf(node) !== "inline" || BREAK_TAGS.has(name.toUpperCase())) {
      read();
    }
  }
  read();
  return keyed;
}
/**
 * Where the page's own document shows a field, an editable part, words that show a key or part
 * of one (`keyRanges`), or a frame that holds any of them or whose document the snapshot
 * does not carry, from a page snapshot, which lays out every shadow tree, closed ones too, and the
 * frames that run in the page's own process: each one's box, and the box of each part inside
 * one, cut to the viewport in whole pixels rounded outward. Read from the page's elements and
 * the words it draws rather than its outline, so a field or a key the outline leaves out is
 * still found. Null when the snapshot carries no laid-out document, or lays one of them out with
 * no box: that page's picture cannot be covered. `editing` is where each laid-out part's styles
 * hold `-webkit-user-modify`, when the snapshot read it, so a part written to is covered too.
 */
export function fieldsFromSnapshot(
  snapshot: PageSnapshot,
  viewport: PageSize,
  keysOf: (at: number) => ReadonlyMap<number, readonly TextStretch[]> = (at) =>
    keyRanges(snapshot, at),
  editing?: number,
): { x: number; y: number; width: number; height: number }[] | null {
  const strings = snapshot.strings ?? [];
  const documents = snapshot.documents ?? [];
  const root = documents[0];
  if (!root?.nodes?.nodeName || !root.layout?.nodeIndex) return null;
  /** For each node of a document: whether it is a field or an editable part, or a frame showing one. */
  const hidingOf = (at: number, depth: number): boolean[] => {
    const nodes = documents[at]?.nodes;
    const names = nodes?.nodeName ?? [];
    const keyed = keysOf(at);
    // A part laid out as written to: inside an editable part, on a page made editable whole, or
    // made so by its style, where the snapshot read `-webkit-user-modify` at `editing`.
    const written = new Set<number>();
    const layout = documents[at]?.layout;
    if (editing !== undefined)
      (layout?.nodeIndex ?? []).forEach((node, row) => {
        if (textAt(strings, layout?.styles?.[row]?.[editing]).startsWith("read-write"))
          written.add(node);
      });
    const attributes = nodes?.attributes ?? [];
    const shows = new Map<number, number>();
    const owners = nodes?.contentDocumentIndex;
    for (let each = 0; each < (owners?.index?.length ?? 0); each += 1) {
      const node = owners?.index?.[each];
      const document = owners?.value?.[each];
      if (node !== undefined && document !== undefined) shows.set(node, document);
    }
    return names.map((name, index) => {
      if (keyed.has(index) || written.has(index)) return true;
      const tag = textAt(strings, name).toUpperCase();
      const pairs = attributes[index] ?? [];
      const attribute = (wanted: string): string | undefined => {
        for (let pair = 0; pair + 1 < pairs.length; pair += 2) {
          if (textAt(strings, pairs[pair]).toLowerCase() === wanted)
            return textAt(strings, pairs[pair + 1]);
        }
        return undefined;
      };
      if (FIELD_TAGS.has(tag))
        return tag !== "INPUT" || attribute("type")?.toLowerCase() !== "hidden";
      const editable = attribute("contenteditable");
      if (editable !== undefined && editable.toLowerCase() !== "false") return true;
      if (!FRAME_TAGS.has(tag)) return false;
      const shown = shows.get(index);
      return (
        shown === undefined || depth >= FRAME_DEPTH || hidingOf(shown, depth + 1).some(Boolean)
      );
    });
  };
  const hiding = hidingOf(0, 0);
  const parents = root.nodes.parentIndex ?? [];
  // Parents come before their children in the snapshot's list.
  const inside: boolean[] = [];
  for (let index = 0; index < hiding.length; index += 1) {
    const parent = parents[index] ?? -1;
    inside[index] = parent >= 0 && (inside[parent] === true || hiding[parent] === true);
  }
  const left = root.scrollOffsetX ?? 0;
  const top = root.scrollOffsetY ?? 0;
  const indexes = root.layout.nodeIndex;
  const bounds = root.layout.bounds ?? [];
  const found: { x: number; y: number; width: number; height: number }[] = [];
  for (let at = 0; at < indexes.length; at += 1) {
    const index = indexes[at] ?? -1;
    const box = bounds[at];
    if (!(hiding[index] || inside[index])) continue;
    if (!box || box.length < 4) return null;
    const [x = 0, y = 0, width = 0, height = 0] = box;
    const x0 = Math.max(0, Math.floor(x - left));
    const y0 = Math.max(0, Math.floor(y - top));
    const x1 = Math.min(viewport.width, Math.ceil(x - left + width));
    const y1 = Math.min(viewport.height, Math.ceil(y - top + height));
    if (x1 - x0 < 1 || y1 - y0 < 1) continue;
    found.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  }
  return found;
}

/**
 * Mark each node the page lays out with whether its window shows it now, and where;
 * a node it does not lay out is left unmarked, and reads as where its
 * parent is.
 */
export function applyScreen(nodes: readonly BrowserNode[], screen: PageScreen): BrowserNode[] {
  if (screen.laidOut.size === 0) return [...nodes];
  return nodes.map((node) => {
    if (node.target === undefined || !screen.laidOut.has(node.target)) return node;
    const box = screen.boxes?.get(node.target);
    return { ...node, onScreen: screen.onScreen.has(node.target), ...(box ? { box } : {}) };
  });
}

function textAt(strings: string[], index: number | undefined): string {
  if (index === undefined || index < 0) return "";
  return strings[index] ?? "";
}

/**
 * The machine-readable time and title tooltip of each element that has
 * one, from a page snapshot. A `time` or `relative-time` element's
 * `datetime`, and any element's `title`.
 */
export function marksFromSnapshot(snapshot: PageSnapshot): Map<number, PageMark> {
  const marks = new Map<number, PageMark>();
  const strings = snapshot.strings ?? [];
  for (const document of snapshot.documents ?? []) {
    const nodes = document.nodes;
    if (!nodes) continue;
    const ids = nodes.backendNodeId ?? [];
    const attributes = nodes.attributes ?? [];
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index];
      if (id === undefined) continue;
      const pairs = attributes[index] ?? [];
      let datetime: string | undefined;
      let title: string | undefined;
      for (let pair = 0; pair + 1 < pairs.length; pair += 2) {
        const key = textAt(strings, pairs[pair]).toLowerCase();
        const value = textAt(strings, pairs[pair + 1]).trim();
        if (!value) continue;
        if (key === "datetime") datetime = value;
        else if (key === "title") title = value;
      }
      if (!datetime && !title) continue;
      const held = marks.get(id);
      marks.set(id, {
        ...(datetime || held?.datetime ? { datetime: datetime ?? held?.datetime } : {}),
        ...(title || held?.title ? { title: title ?? held?.title } : {}),
      });
    }
  }
  return spreadToDescendants(snapshot, marks);
}

/**
 * A time or a title often sits on an element the accessibility tree does
 * not name, while the text inside it does. Copy each mark onto that
 * element's descendants, so the line the crewmate reads carries it.
 */
function spreadToDescendants(
  snapshot: PageSnapshot,
  marks: Map<number, PageMark>,
): Map<number, PageMark> {
  if (marks.size === 0) return marks;
  const spread = new Map(marks);
  for (const document of snapshot.documents ?? []) {
    const nodes = document.nodes;
    if (!nodes) continue;
    const ids = nodes.backendNodeId ?? [];
    const parents = nodes.parentIndex ?? [];
    const children = new Map<number, number[]>();
    for (let index = 0; index < ids.length; index += 1) {
      const parent = parents[index];
      if (parent === undefined || parent < 0) continue;
      const list = children.get(parent) ?? [];
      list.push(index);
      children.set(parent, list);
    }
    const visit = (index: number, mark: PageMark): void => {
      const id = ids[index];
      if (id !== undefined) {
        const held = spread.get(id);
        spread.set(id, {
          ...(mark.datetime || held?.datetime ? { datetime: held?.datetime ?? mark.datetime } : {}),
          ...(mark.title || held?.title ? { title: held?.title ?? mark.title } : {}),
        });
      }
      for (const child of children.get(index) ?? []) visit(child, mark);
    };
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index];
      if (id === undefined) continue;
      const mark = marks.get(id);
      if (mark) visit(index, mark);
    }
  }
  return spread;
}

/**
 * A whole-page picture's size. The page's own width leaves out the
 * scrollbar, so a picture of the check's page is at least as wide as the
 * window it was read in, and never taller than `maxHeight`.
 */
export function fullPageClip(viewport: PageSize, content: PageSize, maxHeight: number): PageSize {
  return {
    width: Math.max(1, viewport.width, Math.ceil(Math.min(content.width, viewport.width * 2))),
    height: Math.max(1, Math.ceil(Math.min(content.height, maxHeight))),
  };
}

/**
 * An error the page logs that says nothing about the page the crewmate
 * opened: a signed-out site asking for its own navigation payload and
 * getting nothing. A real error on that page is still said.
 */
export function isPageNoise(text: string): boolean {
  return text.includes("/_global-navigation/payloads.json") && /\b404\b|Not Found/i.test(text);
}
