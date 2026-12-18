import {
  TASK_BROWSER_PLACES_MAX,
  type TaskBrowserCover,
  type TaskBrowserPlace,
  type TaskBrowserSize,
} from "@shared/taskBrowser";
import { hidePageKeys } from "./keyShapes";
import { type BrowserNode, keysHidden } from "./outline";

/**
 * What a page's outline names on screen (docs/task-browser.md, "Pointing at
 * a page"): each thing by its role and name, with the box its window shows
 * it in, in the outline's own order. The captain's Point at reads it once to
 * say what is under a mark, and to step through the page by keys.
 *
 * Names only. A value typed into the page is never read, and nothing inside
 * a typed field or an editable part of the page is listed, since that text
 * is what someone typed there. Pure: it reads the nodes the host already
 * read for the outline.
 */

/** Roles that hold others and name nothing a person would point at. */
const HOLDERS = new Set([
  "RootWebArea",
  "WebArea",
  "generic",
  "none",
  "presentation",
  "InlineTextBox",
  "LineBreak",
  "ListMarker",
]);

/** Roles a person points at even when the page gives them no name. */
const CONTROLS = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "image",
  "img",
  "slider",
  "switch",
  "tab",
  "menuitem",
  "textbox",
  "searchbox",
  "spinbutton",
]);

/** A field or part of the page someone types into (`outline.ts`, `typedInto`). */
const TYPED = new Set(["textbox", "searchbox", "spinbutton"]);

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

export type PlacesOptions = {
  /** A key, in a format a service issues or shaped like one, reads as hidden, as in the outline: the page may show one the captain made. */
  hideKeys?: boolean;
};

export function pagePlaces(
  nodes: readonly BrowserNode[],
  viewport: TaskBrowserSize,
  options: PlacesOptions = {},
): TaskBrowserPlace[] {
  // Read as the outline reads them, so a key's label hides the key after it here too.
  const read = options.hideKeys ? keysHidden(nodes).nodes : nodes;
  const byId = new Map(read.map((node) => [node.id, node]));
  const children = new Set(read.flatMap((node) => node.childIds));
  const places: TaskBrowserPlace[] = [];
  const seen = new Set<string>();
  const visit = (node: BrowserNode, typed: boolean, above: string): void => {
    if (places.length >= TASK_BROWSER_PLACES_MAX || seen.has(node.id)) return;
    seen.add(node.id);
    const text = node.role === "StaticText";
    const name = squash(node.name).slice(0, 240);
    const role = (text ? "text" : node.role).slice(0, 64);
    const editable = Boolean(node.properties.editable);
    const listed =
      !node.ignored &&
      !typed &&
      !HOLDERS.has(node.role) &&
      // An editable part that is no field may be named by the text typed into it.
      (!editable || TYPED.has(node.role) || node.role === "combobox") &&
      // Text a named thing already says, such as a button's own words, is that thing.
      (text ? name !== "" && name !== above : name !== "" || CONTROLS.has(node.role));
    const box = listed && node.onScreen === true ? shown(node.box, viewport) : undefined;
    if (box) places.push({ role, name, ...box });
    const within = typed || TYPED.has(node.role) || editable;
    for (const id of node.childIds) {
      const child = byId.get(id);
      if (child) visit(child, within, listed && name !== "" ? name : above);
    }
  };
  for (const node of read) if (!children.has(node.id)) visit(node, false, "");
  return places;
}

/**
 * Where the page shows what a picked part's picture never carries (docs/task-browser.md,
 * "Picking an element"): each typed field and editable part, whatever it holds, since what
 * fills it may be what the captain typed, and each thing whose name or value shows a key.
 * Read from the same nodes as the places, so the boxes are the page the picture was held on.
 * A part of one that draws outside it is covered too.
 *
 * Nothing in a frame's document is placed on the window (`applyScreen` places the page's own),
 * so a frame that holds any of them, or whose document could not be read, is covered whole.
 *
 * Nothing when one of them shows with no box the host could read, when the host placed nothing
 * of the page at all, or when there are more than an answer carries: such a page's picture
 * cannot be made safe, so Part of the page is not offered on it.
 */
export function pageCovers(
  nodes: readonly BrowserNode[],
  viewport: TaskBrowserSize,
): TaskBrowserCover[] | undefined {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const children = new Set(nodes.flatMap((node) => node.childIds));
  const covers: TaskBrowserCover[] = [];
  let whole = true;
  // A choice list shows the choice made in it as a field shows its words.
  const typed = (node: BrowserNode) =>
    TYPED.has(node.role) || node.role === "combobox" || Boolean(node.properties.editable);
  const keyed = (node: BrowserNode) =>
    [node.name, node.value ?? ""].some((words) => words && hidePageKeys(words) !== words);
  const unread = (node: BrowserNode) => FRAMES.has(node.role) && node.childIds.length === 0;
  /** Whether a node or anything it holds is covered, or is a frame that could not be read. */
  const hides = (node: BrowserNode): boolean =>
    typed(node) ||
    keyed(node) ||
    unread(node) ||
    node.childIds.some((id) => {
      const child = byId.get(id);
      return child !== undefined && hides(child);
    });
  const cover = (box: TaskBrowserCover, covered: readonly TaskBrowserCover[]): boolean => {
    if (covered.some((outer) => within(box, outer))) return false;
    if (covers.length >= TASK_BROWSER_PLACES_MAX) whole = false;
    else covers.push(box);
    return true;
  };
  /**
   * `inside`: the node is inside a typed field or editable part, so all of it is covered;
   * `covered`: the covers of the parts it is inside.
   */
  const visit = (node: BrowserNode, inside: boolean, covered: readonly TaskBrowserCover[]) => {
    if (!whole) return;
    if (FRAMES.has(node.role)) {
      // The frame's own box holds everything its document shows.
      if (node.onScreen === false || !(inside || hides(node))) return;
      const box = shown(node.box, viewport);
      if (box) cover(box, covered);
      else if (node.onScreen === true || covered.length === 0) whole = false;
      return;
    }
    const hidden = inside || typed(node);
    let around = covered;
    // A part the window does not show needs no cover of its own, but what it holds is still
    // read: a part the page positions shows where the box round it, of no size, does not.
    if ((hidden || keyed(node)) && node.onScreen !== false) {
      const box = shown(node.box, viewport);
      if (box) {
        if (cover(box, covered)) around = [...covered, box];
      } else if (node.onScreen === true && node.box === undefined && covered.length === 0) {
        whole = false;
        return;
      }
    }
    // A field the page does not lay out is covered by what inside it shows.
    for (const id of node.childIds) {
      const child = byId.get(id);
      if (child) visit(child, hidden, around);
    }
  };
  // A read the host placed nothing of, as where the page's snapshot failed, says nothing of
  // where its fields show: it may show them anywhere.
  if (!nodes.some((node) => node.onScreen !== undefined))
    return nodes.some((node) => typed(node) || keyed(node) || unread(node)) ? undefined : [];
  for (const node of nodes) if (!children.has(node.id)) visit(node, false, []);
  return whole ? covers : undefined;
}

// i18n-exempt: the browser's accessibility role names for a frame, never shown
const FRAMES = new Set(["Iframe", "IframePresentational"]);

/**
 * The outline's covers (`pageCovers`) with the boxes the page's own elements show a field, an
 * editable part, a key or a frame in, read from the page held with the picture
 * (`fieldsFromSnapshot`, `HeldPage.covers`), so a field the outline leaves out is covered too:
 * nothing where either read is missing, or where together they are more than an answer carries,
 * since that picture cannot be made safe.
 */
export function heldCovers(
  covers: readonly TaskBrowserCover[] | undefined,
  fields: readonly TaskBrowserCover[] | null | undefined,
): TaskBrowserCover[] | undefined {
  if (!covers || !fields) return undefined;
  const all = [...covers];
  for (const box of fields) {
    if (all.some((outer) => within(box, outer))) continue;
    if (all.length >= TASK_BROWSER_PLACES_MAX) return undefined;
    all.push(box);
  }
  return all;
}

/** Whether one box lies wholly inside another. */
function within(box: TaskBrowserCover, outer: TaskBrowserCover): boolean {
  return (
    box.x >= outer.x &&
    box.y >= outer.y &&
    box.x + box.width <= outer.x + outer.width &&
    box.y + box.height <= outer.y + outer.height
  );
}

/** The part of a box the window shows, in whole pixels; nothing for a part too small to point at. */
function shown(
  box: BrowserNode["box"],
  viewport: TaskBrowserSize,
): { x: number; y: number; width: number; height: number } | undefined {
  if (!box) return undefined;
  const left = Math.max(0, Math.round(box.x));
  const top = Math.max(0, Math.round(box.y));
  const right = Math.min(viewport.width, Math.round(box.x + box.width));
  const bottom = Math.min(viewport.height, Math.round(box.y + box.height));
  if (right - left < 1 || bottom - top < 1) return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
}
