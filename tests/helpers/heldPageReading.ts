import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PageSnapshot } from "../../src/core/browser/reading";
import type { HostPageName } from "../../src/core/host";

/**
 * A sign-up page as installed Google Chrome read it for Point at's Part of the page
 * (`tests/fixtures/point-at-held/page.html`, laid out at 800 by 600 with a name typed into its
 * field and words typed into its editable notes): the snapshot the host's `pageElements` read,
 * the role, name and name source it read for each part with an id, and the node its hit test
 * found at the middle of each. The page's key reads `{{key}}` in the files, and each piece of it
 * the page shows apart reads `{{key from to}}`, such as `{{key 0 11}}`, or `{{key from}}` to its
 * end; its second key reads `{{other}}`. They are put back here, so no scanner reads the files as
 * holding a key.
 */
export type HeldReading = {
  viewport: { width: number; height: number };
  snapshot: PageSnapshot;
  names: Record<string, HostPageName | null>;
  hits: Record<
    string,
    { at: { x: number; y: number }; hit: { node: number; frame: string } | null }
  >;
};

/** The key the page shows, whole and in parts, assembled so no scanner reads this file as one. */
export const HELD_KEY = ["github", "pat", "11FIXTURE0INVENTED0NOT0A0KEY0000000"].join("_");

/**
 * A second key the page names only in an attribute, in the same format and with the same prefix
 * as the one its words show, and no other piece of it in common.
 */
export const HELD_OTHER_KEY = ["github", "pat", "22SECOND0SAMPLE0ONLY0FOR0TESTS00000"].join("_");

/** The words typed into the page before it was read: never in anything a pick carries. */
export const HELD_TYPED = ["Sam Typed", "Gate code 4471"];

export function heldReading(): HeldReading {
  const text = readFileSync(join(__dirname, "../fixtures/point-at-held/reading.json"), "utf8");
  const filled = text
    .replace(/\{\{key(?: (\d+))?(?: (\d+))?\}\}/g, (_whole, from?: string, to?: string) =>
      HELD_KEY.slice(from ? Number(from) : 0, to ? Number(to) : undefined),
    )
    .replaceAll("{{other}}", HELD_OTHER_KEY);
  return JSON.parse(filled) as HeldReading;
}

/** The browser's own number for the element of the page's own document with this id. */
export function heldNode(reading: HeldReading, id: string): number {
  const strings = reading.snapshot.strings ?? [];
  const nodes = reading.snapshot.documents?.[0]?.nodes;
  const index = (nodes?.attributes ?? []).findIndex((pairs) => {
    for (let at = 0; at + 1 < pairs.length; at += 2)
      if (strings[pairs[at] ?? -1] === "id" && strings[pairs[at + 1] ?? -1] === id) return true;
    return false;
  });
  const node = nodes?.backendNodeId?.[index];
  if (index < 0 || node === undefined) throw new Error(`the recorded page has no element #${id}`);
  return node;
}

/** The page's reads as the recorded Chrome answered them, for a stand-in page to give. */
export function heldReads(reading: HeldReading) {
  const names = new Map(
    Object.entries(reading.names).map(([id, name]) => [heldNode(reading, id), name]),
  );
  return {
    snapshot: async () => structuredClone(reading.snapshot),
    nodeAt: async (point: { x: number; y: number }) =>
      Object.values(reading.hits).find((each) => each.at.x === point.x && each.at.y === point.y)
        ?.hit ?? null,
    nameOf: async (node: number) => names.get(node) ?? null,
    reactOf: async () => ({}),
  };
}
