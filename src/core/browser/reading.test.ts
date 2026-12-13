import { describe, expect, it } from "vitest";
import type { BrowserNode } from "./outline";
import {
  applyMarks,
  applyScreen,
  fieldsFromSnapshot,
  fullPageClip,
  isPageNoise,
  marksFromSnapshot,
  screenFromSnapshot,
  snapshotInPagePixels,
  snapshotRatio,
} from "./reading";

const strings = [
  "time",
  "datetime",
  "2026-10-08T21:52:52Z",
  "title",
  "Oct 8, 2026, 2:52 PM PDT",
  "div",
];

describe("marks read off a page", () => {
  it("reads a time element's datetime and a title tooltip, and ignores the rest", () => {
    const marks = marksFromSnapshot({
      strings,
      documents: [
        {
          nodes: {
            nodeName: [0, 5],
            backendNodeId: [40, 41],
            attributes: [
              [1, 2, 3, 4],
              [3, 4],
            ],
          },
        },
      ],
    });
    expect(marks.get(40)).toEqual({
      datetime: "2026-10-08T21:52:52Z",
      title: "Oct 8, 2026, 2:52 PM PDT",
    });
    expect(marks.get(41)).toEqual({ title: "Oct 8, 2026, 2:52 PM PDT" });
    expect(marks.has(99)).toBe(false);
  });

  it("copies a time onto the text inside it, which is what the outline names", () => {
    const marks = marksFromSnapshot({
      strings: ["time", "datetime", "2026-10-08T21:52:52Z", "#text"],
      documents: [
        {
          nodes: {
            nodeName: [0, 3],
            backendNodeId: [40, 80],
            attributes: [[1, 2], []],
            parentIndex: [-1, 0],
          },
        },
      ],
    });
    expect(marks.get(80)).toEqual({ datetime: "2026-10-08T21:52:52Z" });
  });

  it("copies those marks onto the accessibility node they belong to", () => {
    const nodes: BrowserNode[] = [
      {
        id: "1",
        role: "StaticText",
        name: "2 hours ago",
        ignored: false,
        childIds: [],
        target: 40,
        properties: {},
      },
    ];
    const marked = applyMarks(nodes, new Map([[40, { datetime: "2026-10-08T21:52:52Z" }]]));
    expect(marked[0]?.properties.datetime).toBe("2026-10-08T21:52:52Z");
    expect(nodes[0]?.properties.datetime).toBeUndefined();
  });
});

describe("a whole-page picture", () => {
  it("is at least as wide as the window, so the scrollbar is not left out", () => {
    expect(
      fullPageClip({ width: 1280, height: 800 }, { width: 1265, height: 2400 }, 8_000),
    ).toEqual({
      width: 1280,
      height: 2400,
    });
    expect(
      fullPageClip({ width: 1280, height: 800 }, { width: 2000, height: 9_000 }, 8_000),
    ).toEqual({
      width: 2000,
      height: 8_000,
    });
  });
});

describe("a page error that says nothing about the page", () => {
  it("leaves out a signed-out navigation payload 404, and keeps a real error", () => {
    expect(
      isPageNoise(
        "Failed to load resource: the server responded with a status of 404 () (https://github.com/_global-navigation/payloads.json)",
      ),
    ).toBe(true);
    expect(isPageNoise("TypeError: x is undefined")).toBe(false);
    expect(isPageNoise("Failed to load resource: 404 (https://example.com/missing)")).toBe(false);
  });
});

describe("which elements the window shows", () => {
  const viewport = { width: 1280, height: 800 };
  // Four laid-out elements on a page scrolled 1,000 pixels down; a fifth is not laid out.
  const snapshot = {
    documents: [
      {
        nodes: { backendNodeId: [10, 11, 12, 13, 14] },
        layout: {
          nodeIndex: [0, 1, 2, 3],
          bounds: [
            [0, 0, 1280, 3000],
            [8, 200, 600, 40],
            [8, 1200, 600, 40],
            [8, 1900, 600, 40],
          ],
        },
        scrollOffsetY: 1000,
      },
      // A frame's own document is not read.
      { nodes: { backendNodeId: [20] }, layout: { nodeIndex: [0], bounds: [[0, 0, 10, 10]] } },
    ],
  };

  it("reads an element on screen when its box meets the window once the scroll is taken off", () => {
    const screen = screenFromSnapshot(snapshot, viewport);
    expect([...screen.onScreen].sort()).toEqual([10, 12]);
    expect([...screen.laidOut].sort()).toEqual([10, 11, 12, 13]);
  });

  it("marks only the nodes the page lays out, leaving the rest to their parent", () => {
    const node = (target: number): BrowserNode => ({
      id: String(target),
      role: "StaticText",
      name: "",
      ignored: false,
      childIds: [],
      properties: {},
      target,
    });
    const marked = applyScreen(
      [node(11), node(12), node(14)],
      screenFromSnapshot(snapshot, viewport),
    );
    expect(marked.map((each) => each.onScreen)).toEqual([false, true, undefined]);
    expect(applyScreen([node(11)], screenFromSnapshot({}, viewport))[0]?.onScreen).toBeUndefined();
  });

  it("gives each element the window shows its box from the window's top left, for Point at", () => {
    const screen = screenFromSnapshot(snapshot, viewport);
    expect(screen.boxes?.get(12)).toEqual({ x: 8, y: 200, width: 600, height: 40 });
    expect(screen.boxes?.has(11)).toBe(false);
    expect(screen.boxes?.has(13)).toBe(false);
    const [shown, above] = applyScreen(
      [
        {
          id: "12",
          role: "link",
          name: "",
          ignored: false,
          childIds: [],
          properties: {},
          target: 12,
        },
        {
          id: "11",
          role: "link",
          name: "",
          ignored: false,
          childIds: [],
          properties: {},
          target: 11,
        },
      ],
      screen,
    );
    expect(shown?.box).toEqual({ x: 8, y: 200, width: 600, height: 40 });
    expect(above?.box).toBeUndefined();
  });
});

// Intent: a picked part's picture shows no key and no typed value (docs/task-browser.md,
// "Pointing at a part of the page"), read off the page's own elements as the host's snapshot
// lays them out.
/**
 * Intent: the approved element-grab plan - typed fields are covered in what a pick sends, on a
 * work computer's browser too. Readings from Google Chrome 158 in a window on a Retina display,
 * under a 1280 by 800 one-to-one device metrics override: an input at 67,20, 100 by 21.5 in the
 * page's own pixels, scrolled 30 pixels down.
 */
describe("a snapshot taken at a high-density screen's density", () => {
  const metrics = {
    layoutViewport: { pageX: 0, pageY: 0, clientWidth: 2560, clientHeight: 1600 },
    cssLayoutViewport: { pageX: 0, pageY: 0, clientWidth: 1280, clientHeight: 800 },
  };
  const taken = {
    documents: [
      {
        nodes: { backendNodeId: [1, 2, 3, 4] },
        layout: {
          nodeIndex: [0, 1, 2, 3],
          bounds: [
            [0, 0, 2560, 1600],
            [0, 0, 2560, 1600],
            [0, 0, 2560, 1600],
            [134, 100, 200, 43],
          ],
        },
        scrollOffsetY: 60,
      },
    ],
  };

  it("places each box in the page's own pixels, where the page and its picture have it", () => {
    const ratio = snapshotRatio(metrics);
    expect(ratio).toBe(2);
    const screen = screenFromSnapshot(snapshotInPagePixels(taken, ratio), {
      width: 1280,
      height: 800,
    });
    expect(screen.boxes?.get(4)).toEqual({ x: 67, y: 20, width: 100, height: 21.5 });
  });

  it("leaves a snapshot from a one-to-one screen as it is", () => {
    const same = { ...metrics, layoutViewport: metrics.cssLayoutViewport };
    expect(snapshotInPagePixels(taken, snapshotRatio(same))).toBe(taken);
  });
});

describe("where a held page's picture is covered", () => {
  const viewport = { width: 1280, height: 800 };
  // Assembled so no scanner reads this file as holding a key.
  const KEY = ["github", "pat", "11FIXTURE0INVENTED0NOT0A0KEY0000000"].join("_");
  const START = "github_pat_";
  const REST = KEY.slice(START.length);
  /**
   * A page laying out a heading, a line of three runs and a block after it, the way
   * `DOMSnapshot.captureSnapshot` lists them: each node's name and parent, each laid-out node's
   * box, the words it draws and its `display` (a text's is its element's).
   */
  const page = (heading: string, runs: [string, string, string], next = "") => {
    const strings = [
      "#document",
      "HTML",
      "BODY",
      "H2",
      "#text",
      "P",
      "SPAN",
      "B",
      "DIV",
      "block",
      "inline",
      heading,
      ...runs,
      next,
    ];
    const [block, inline] = [9, 10];
    return {
      strings,
      documents: [
        {
          nodes: {
            // #document HTML BODY H2 text P text SPAN text B text DIV text
            nodeName: [0, 1, 2, 3, 4, 5, 4, 6, 4, 7, 4, 8, 4],
            parentIndex: [-1, 0, 1, 2, 3, 2, 5, 5, 7, 5, 9, 2, 11],
          },
          layout: {
            nodeIndex: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
            bounds: [
              [0, 0, 1280, 800],
              [0, 0, 1280, 800],
              [8, 8, 400, 24],
              [8, 8, 96, 24],
              [8, 40, 600, 20],
              [8, 40, 72, 20],
              [80, 40, 96, 20],
              [80, 40, 96, 20],
              [176, 40, 280, 20],
              [176, 40, 280, 20],
              [8, 60, 600, 20],
              [8, 60, 40, 20],
            ],
            text: [-1, -1, -1, 11, -1, 12, -1, 13, -1, 14, -1, 15],
            styles: [
              [block],
              [block],
              [block],
              [block],
              [block],
              [block],
              [inline],
              [inline],
              [inline],
              [inline],
              [block],
              [block],
            ],
          },
        },
      ],
    };
  };

  it("covers a key the page draws in styled parts, each part where it shows", () => {
    const covers = fieldsFromSnapshot(page("Settings", ["Your key ", START, REST]), viewport);
    expect(covers).toEqual([
      { x: 80, y: 40, width: 96, height: 20 },
      { x: 176, y: 40, width: 280, height: 20 },
    ]);
  });

  it("covers a key starting a run after another block's last word, and not that word", () => {
    const covers = fieldsFromSnapshot(page("Signing key", ["", START, REST]), viewport);
    expect(covers).toEqual([
      { x: 80, y: 40, width: 96, height: 20 },
      { x: 176, y: 40, width: 280, height: 20 },
    ]);
  });

  it("leaves the words of the block after a key uncovered", () => {
    const covers = fieldsFromSnapshot(
      page("Settings", ["Your key ", START, REST], "Copy"),
      viewport,
    );
    expect(covers).toEqual([
      { x: 80, y: 40, width: 96, height: 20 },
      { x: 176, y: 40, width: 280, height: 20 },
    ]);
  });

  it("covers a whole key a run shows right after a word, with nothing between them", () => {
    const covers = fieldsFromSnapshot(page("Settings", ["Your key", KEY, ""]), viewport);
    expect(covers).toEqual([{ x: 80, y: 40, width: 96, height: 20 }]);
  });

  it("covers a key styled in parts that starts right after a word, with nothing between", () => {
    const covers = fieldsFromSnapshot(page("Settings", ["Key", START, REST]), viewport);
    expect(covers).toEqual([
      { x: 80, y: 40, width: 96, height: 20 },
      { x: 176, y: 40, width: 280, height: 20 },
    ]);
  });

  it("answers no covers when it lays out a field with no box, so the picture goes nowhere", () => {
    const field = (box: number[]) => ({
      strings: ["#document", "HTML", "BODY", "INPUT"],
      documents: [
        {
          nodes: { nodeName: [0, 1, 2, 3], parentIndex: [-1, 0, 1, 2] },
          layout: { nodeIndex: [1, 2, 3], bounds: [[0, 0, 1280, 800], [0, 0, 1280, 800], box] },
        },
      ],
    });
    expect(fieldsFromSnapshot(field([]), viewport)).toBeNull();
    expect(fieldsFromSnapshot(field([8, 8, 200, 24]), viewport)).toEqual([
      { x: 8, y: 8, width: 200, height: 24 },
    ]);
  });
});
