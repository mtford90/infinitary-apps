import { describe, expect, it, vi } from "vitest";
import { cutOf, placeInCut } from "../src/shared/cardNoteMarks";
import {
  type CardNote,
  cardNotesSchema,
  MARKED_PICTURES_LINE,
  markNumbers,
  NOTE_LINE_POINTS_MAX,
  NOTE_PLACE_LINES_MAX,
  type NotePlace,
  noteTexts,
  PAGE_NOTE_KEY,
  PAGE_NOTE_KIND,
  pointedAtLines,
} from "../src/shared/cardNotes";
import { notePart, notePartIn, sameNoteTarget } from "../src/shared/cardNoteTargets";
import * as partsOwner from "../src/shared/cardParts";
import { cardNavigationParts } from "../src/shared/cardParts";
import { SETTLE_FACTS_OPEN, splitSettleFacts } from "../src/shared/cards";
import { FRAME_BRIDGE_VERSION, frameMessageSchema } from "../src/shared/plugins/bridge";
import {
  ANNOTATION_BODY,
  ANNOTATION_COMMENT,
  ANNOTATION_DRAWING,
  ANNOTATION_DRAWING_CAPTION,
  ANNOTATION_RANGE,
  ANNOTATION_RANGE_END,
} from "./fixtures/cardAnnotations";

/** Intent: the approved desktop annotation plan keeps exact ranges and identifies moved or missing parts. */
function rangeNote(): CardNote {
  const part = cardNavigationParts(ANNOTATION_BODY)[0];
  if (!part) throw new Error("missing example paragraph");
  const start = "A change the queue sent back showed as a ".length;
  return {
    start: part.start,
    key: part.key,
    kind: "text",
    excerpt: ANNOTATION_RANGE,
    span: { start, end: start + ANNOTATION_RANGE.length },
    comment: ANNOTATION_COMMENT,
    line: 1,
  };
}
describe("card annotations (captain-approved desktop plan)", () => {
  it("maps repeated merge-card parts through the same fact-strip removal as normal reveals (review f2)", () => {
    const facts = `${SETTLE_FACTS_OPEN}<span data-fact="checks">The checks passed</span></div>`;
    const source = `${ANNOTATION_BODY}${facts}${ANNOTATION_BODY}`;
    const split = splitSettleFacts(source);
    if (!split) throw new Error("missing actual settle-facts projection");
    const sourceParts = cardNavigationParts(source);
    const repeated = sourceParts.filter((part) => part.key === rangeNote().key).at(-1);
    if (!repeated) throw new Error("missing repeated example paragraph");
    const note = { ...rangeNote(), start: repeated.start };
    const parts = cardNavigationParts(split.body);
    const map = (start: number) => (start > split.at ? start - split.facts.length : start);
    const parse = vi.spyOn(partsOwner, "cardNavigationParts");
    try {
      expect(notePartIn(parts, note, map)).toBe(map(repeated.start));
      expect(notePartIn(parts, note)).toBeUndefined();
      // Review f4: resolving any number of queued targets reuses this parsed projection.
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });
  it("ignores comment-only edits but observes changed frame targets (review f4)", () => {
    const note = rangeNote();
    expect(
      sameNoteTarget(note, {
        ...note,
        comment: "",
        span: note.span ? { ...note.span } : undefined,
      }),
    ).toBe(true);
    expect(sameNoteTarget(note, { ...note, start: note.start + ANNOTATION_BODY.length })).toBe(
      false,
    );
    expect(sameNoteTarget(note, undefined)).toBe(false);
  });
  it("keeps range offsets through the bridge and refuses reversed or unbounded picks", () => {
    const { start, kind, excerpt, span } = rangeNote();
    const message = {
      fm: FRAME_BRIDGE_VERSION,
      type: "annotate",
      focus: false,
      document: "shown-card",
      target: { start, kind, excerpt, span },
      box: { top: 20, bottom: 36, left: 24, right: 160 },
    };
    expect(frameMessageSchema.parse(message)).toEqual(message);
    expect(
      frameMessageSchema.safeParse({
        ...message,
        target: { ...message.target, span: { start: span?.end, end: span?.start } },
      }).success,
    ).toBe(false);
    expect(
      frameMessageSchema.safeParse({
        ...message,
        target: { ...message.target, excerpt: ANNOTATION_BODY.repeat(2) },
      }).success,
    ).toBe(false);
  });
  it("names the range, comment and body line for the author, including notes without comments", () => {
    const note = rangeNote();
    expect(
      pointedAtLines([note, { ...note, kind: "paragraph", span: undefined, comment: "" }]),
    ).toEqual([
      "Pointed at:",
      `- text ${JSON.stringify(ANNOTATION_RANGE)} (characters ${note.span?.start}–${note.span?.end}), body line 1, the captain wrote: ${JSON.stringify(ANNOTATION_COMMENT)}`,
      `- paragraph ${JSON.stringify(ANNOTATION_RANGE)}, body line 1: No comment`,
    ]);
    expect(cardNotesSchema.parse([note])[0]).toEqual(note);
  });
  it("finds a moved unchanged part and refuses a missing or ambiguous part", () => {
    const note = rangeNote();
    const moved = `<p>The check passed.</p>\n${ANNOTATION_BODY}`;
    expect(notePart(moved, note)).toBe(moved.indexOf(ANNOTATION_BODY));
    expect(notePart("<p>The queue passed.</p>", note)).toBeUndefined();
    expect(
      notePart(`<p>The check passed.</p>${ANNOTATION_BODY}${ANNOTATION_BODY}`, note),
    ).toBeUndefined();
  });
  it("keeps both endpoints of a selection across parts and marks a removed endpoint stale", () => {
    const parts = cardNavigationParts(ANNOTATION_BODY),
      first = parts[0],
      last = parts[1];
    if (!first || !last) throw new Error("example endpoints missing");
    const note = {
      ...rangeNote(),
      endKey: last.key,
      span: {
        start: rangeNote().span?.start ?? 0,
        end: ANNOTATION_RANGE_END.length,
        endPart: last.start,
      },
    };
    expect(cardNotesSchema.parse([note])[0]).toEqual(note);
    expect(notePart(ANNOTATION_BODY, note)).toBe(first.start);
    const withoutEnd = ANNOTATION_BODY.slice(0, last.start);
    expect(notePart(withoutEnd, note)).toBeUndefined();
  });
});

/**
 * Intent: the accepted Point at plan's place in a picture - a note names a box, a spot or drawn
 * lines in the picture's own pixels, and the author reads where each numbered mark is.
 */
const DRAWING = { width: 750, height: 120 };
/** A note on the card's drawing, as the viewer queues one: the caption is its excerpt. */
function drawingNote(place: Omit<NotePlace, "width" | "height">, comment: string): CardNote {
  const part = cardNavigationParts(`${ANNOTATION_BODY}\n${ANNOTATION_DRAWING}`).at(-1);
  if (!part) throw new Error("missing example drawing");
  return {
    start: part.start,
    key: part.key,
    kind: "drawing",
    excerpt: ANNOTATION_DRAWING_CAPTION,
    comment,
    line: 4,
    place: { ...DRAWING, ...place },
  };
}
const CARD_BOX = { box: { x: 450, y: 25, width: 280, height: 70 } };
const ARROW_SPOT = { box: { x: 375, y: 60, width: 0, height: 0 } };
const UNDERLINE = {
  lines: [
    [
      { x: 40, y: 72 },
      { x: 96, y: 74, w: 3 },
      { x: 152, y: 71 },
    ],
  ],
};

describe("a note's place in a picture (accepted Point at plan)", () => {
  it("keeps a box, a spot and drawn lines in whole pixels, and refuses a place past its limits", () => {
    const notes = [
      drawingNote(CARD_BOX, "Say which card"),
      drawingNote(ARROW_SPOT, ""),
      drawingNote(UNDERLINE, "Name the check"),
    ];
    expect(cardNotesSchema.parse(notes)).toEqual(notes);
    const refused = (place: unknown) =>
      !cardNotesSchema.safeParse([{ ...notes[0], place: { ...DRAWING, ...(place as object) } }])
        .success;
    // A place marks something: a size alone is none.
    expect(refused({ box: undefined })).toBe(true);
    expect(refused({ box: { x: 450.5, y: 25, width: 280, height: 70 } })).toBe(true);
    expect(refused({ box: { x: -1, y: 25, width: 280, height: 70 } })).toBe(true);
    const point = { x: 40, y: 72 };
    expect(refused({ lines: [Array(NOTE_LINE_POINTS_MAX).fill(point)] })).toBe(false);
    expect(refused({ lines: [Array(NOTE_LINE_POINTS_MAX + 1).fill(point)] })).toBe(true);
    expect(refused({ lines: Array(NOTE_PLACE_LINES_MAX + 1).fill([point]) })).toBe(true);
    expect(refused({ lines: [[]] })).toBe(true);
  });

  it("numbers marks in the order queued and tells the author where each one is", () => {
    const notes = [
      drawingNote(CARD_BOX, "Say which card"),
      rangeNote(),
      drawingNote({ ...ARROW_SPOT, picture: 2 }, ""),
      drawingNote(UNDERLINE, "Name the check"),
    ];
    // A note on words has no mark, and takes no number.
    expect(markNumbers(notes)).toEqual([1, undefined, 2, 3]);
    const drawing = `- drawing ${JSON.stringify(ANNOTATION_DRAWING_CAPTION)}`;
    expect(pointedAtLines(notes)).toEqual([
      "Pointed at:",
      `${drawing}, mark 1, box 450,25 280×70 in the 750×120 picture, body line 4, the captain wrote: "Say which card"`,
      `- text ${JSON.stringify(ANNOTATION_RANGE)} (characters ${rangeNote().span?.start}–${rangeNote().span?.end}), body line 1, the captain wrote: ${JSON.stringify(ANNOTATION_COMMENT)}`,
      `${drawing}, mark 2, spot at 375,60 in the 750×120 picture, picture 2 of its part, body line 4: No comment`,
      `${drawing}, mark 3, a line drawn within 40,71 112×3 in the 750×120 picture, body line 4, the captain wrote: "Name the check"`,
      MARKED_PICTURES_LINE,
    ]);
    // Notes with no place promise no marked picture.
    expect(pointedAtLines([rangeNote()])).not.toContain(MARKED_PICTURES_LINE);
  });

  it("writes each place into the saved reply's words, which a view that cannot draw a mark reads", () => {
    expect(noteTexts([rangeNote(), drawingNote(CARD_BOX, "Say which card")])).toEqual([
      `Pointed at text: “${ANNOTATION_RANGE}”\n${ANNOTATION_COMMENT}`,
      `Pointed at drawing: “${ANNOTATION_DRAWING_CAPTION}” (mark 1, box 450,25 280×70 in the 750×120 picture)\nSay which card`,
    ]);
  });
});

/** Intent: the accepted plan's Point at on a running page - the note names the page and what is under the mark. */
describe("a note on a running page (accepted Point at plan)", () => {
  const pageNote = (page: CardNote["page"], place: Omit<NotePlace, "width" | "height">) =>
    ({
      start: 0,
      key: PAGE_NOTE_KEY,
      kind: PAGE_NOTE_KIND,
      excerpt: page?.title ?? "",
      comment: "This should say what happens next",
      line: 1,
      place: { width: 1280, height: 800, ...place },
      page,
    }) satisfies CardNote;
  const signUp = { url: "http://localhost:5173/sign-up", title: "Sign up" };

  it("names the page, its address, the place and what the outline reads under the mark", () => {
    const notes = [
      pageNote(
        { ...signUp, under: { role: "text", name: "Name" } },
        { box: { x: 40, y: 132, width: 47, height: 18 } },
      ),
      // A control the page gives no name is named by its role alone; a mark on nothing names only its place.
      pageNote(
        { ...signUp, under: { role: "button", name: "" } },
        { box: { x: 1252, y: 28, width: 0, height: 0 } },
      ),
      pageNote(signUp, { box: { x: 700, y: 500, width: 200, height: 120 } }),
    ];
    expect(cardNotesSchema.parse(notes)).toEqual(notes);
    const page = '- page "Sign up" (http://localhost:5173/sign-up)';
    const said = "This should say what happens next";
    expect(pointedAtLines(notes)).toEqual([
      "Pointed at:",
      `${page}, mark 1, box 40,132 47×18 in the 1280×800 picture, on text "Name", the captain wrote: ${JSON.stringify(said)}`,
      `${page}, mark 2, spot at 1252,28 in the 1280×800 picture, on button, the captain wrote: ${JSON.stringify(said)}`,
      `${page}, mark 3, box 700,500 200×120 in the 1280×800 picture, the captain wrote: ${JSON.stringify(said)}`,
      MARKED_PICTURES_LINE,
    ]);
    expect(noteTexts(notes)[0]).toBe(
      `Pointed at page: “Sign up” (http://localhost:5173/sign-up) (mark 1, box 40,132 47×18 in the 1280×800 picture), on text "Name"\n${said}`,
    );
  });

  // INFI-93's plan, part 1: the first mate beside a page gets the places pointed at and
  // never a picture, so its lines name no mark or box and claim no marked picture.
  it("names only the page and what is under each place for a reader no marked picture goes to", () => {
    const notes = [
      pageNote(
        { ...signUp, under: { role: "heading", name: "Sign up" } },
        { box: { x: 8, y: 21, width: 1264, height: 37 } },
      ),
      pageNote(signUp, { box: { x: 700, y: 500, width: 200, height: 120 } }),
    ];
    const page = '- page "Sign up" (http://localhost:5173/sign-up)';
    const said = JSON.stringify("This should say what happens next");
    expect(pointedAtLines(notes, { pictures: false })).toEqual([
      "Pointed at:",
      `${page}, on heading "Sign up", the captain wrote: ${said}`,
      `${page}, the captain wrote: ${said}`,
    ]);
  });

  /** Intent: the approved element-grab plan - each pick sends what Orca's grab sends where it is safe. */
  it("writes what a picked part of the page is under its line, for the crewmate to find it in the page's code", () => {
    const element = {
      tag: "button",
      selector: "#create-account",
      path: "main > form#sign-up > button#create-account",
      html: '<button id="create-account" type="submit">Create account</button>',
      text: "Create account",
      role: "button",
      name: "Create account",
      box: { x: 40, y: 212, width: 132, height: 36 },
      styles: { display: "inline-flex", "background-color": "rgb(37, 99, 235)" },
      react: "SignUpForm > SubmitButton",
      source: "src/pages/SignUp.tsx:58:9",
    };
    const note = pageNote(
      { ...signUp, under: { role: "button", name: "Create account" }, element },
      { box: { x: 40, y: 212, width: 132, height: 36 } },
    );
    expect(cardNotesSchema.parse([note])).toEqual([note]);
    const said = "This should say what happens next";
    const lines = [
      '  element <button>, selector "#create-account", at 40,212 132×36 in the page\'s own pixels',
      '  path "main > form#sign-up > button#create-account"',
      '  text "Create account"',
      '  React SignUpForm > SubmitButton, source "src/pages/SignUp.tsx:58:9"',
      "  styles display: inline-flex; background-color: rgb(37, 99, 235)",
      `  HTML ${JSON.stringify(element.html)}`,
    ];
    expect(pointedAtLines([note])).toEqual([
      "Pointed at:",
      [
        `- page "Sign up" (http://localhost:5173/sign-up), mark 1, box 40,212 132×36 in the 1280×800 picture, on button "Create account", the captain wrote: ${JSON.stringify(said)}`,
        ...lines,
      ].join("\n"),
      MARKED_PICTURES_LINE,
    ]);
    // A part the page drew without React, words or styles names only what it has.
    const bare = pageNote(
      {
        ...signUp,
        element: {
          ...element,
          text: "",
          styles: {},
          react: undefined,
          source: undefined,
          html: "",
        },
      },
      { box: { x: 40, y: 212, width: 132, height: 36 } },
    );
    expect(pointedAtLines([bare])[1]?.split("\n").slice(1)).toEqual(lines.slice(0, 2));
  });
});

/** Intent: the approved element-grab plan - each pick sends the cropped picture with numbered marks. */
describe("the picture a reply carries for picked parts of the page", () => {
  const picked = (box: { x: number; y: number; width: number; height: number }): NotePlace => ({
    width: 1280,
    height: 800,
    box,
  });

  it("cuts close round the picked parts with room on every side, never smaller than 320×200", () => {
    // One button: 96 pixels across with 48 of room each side is 192, so the least width holds.
    expect(
      cutOf({ width: 1280, height: 800 }, [picked({ x: 312, y: 189, width: 96, height: 33 })]),
    ).toEqual({ x: 200, y: 106, width: 320, height: 200 });
    // Two parts far apart: the cut holds both, with the room round them.
    expect(
      cutOf({ width: 1280, height: 800 }, [
        picked({ x: 100, y: 100, width: 200, height: 40 }),
        picked({ x: 700, y: 400, width: 160, height: 40 }),
      ]),
    ).toEqual({ x: 52, y: 52, width: 856, height: 436 });
    // A part at the picture's edge keeps the cut inside the picture.
    expect(
      cutOf({ width: 1280, height: 800 }, [picked({ x: 1200, y: 0, width: 80, height: 24 })]),
    ).toEqual({ x: 960, y: 0, width: 320, height: 200 });
    // Parts that fill the picture send it whole.
    expect(
      cutOf({ width: 1280, height: 800 }, [picked({ x: 0, y: 0, width: 1280, height: 800 })]),
    ).toBeUndefined();
  });

  it("moves each mark into the cut picture so its number stays on what it marks", () => {
    const cut = { x: 200, y: 106, width: 320, height: 200 };
    expect(placeInCut(picked({ x: 312, y: 189, width: 96, height: 33 }), cut)).toEqual({
      width: 320,
      height: 200,
      box: { x: 112, y: 83, width: 96, height: 33 },
    });
  });
});
