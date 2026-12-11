import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { keyStep, middleBox, movedBox, sizedBox } from "../../src/shared/cardNoteMarks";
import {
  type CardNote,
  NOT_SENT,
  NOTE_COMMENT_LABEL,
  type NotePlace,
  noteLabel,
  STALE_NOTE,
} from "../../src/shared/cardNotes";
import { CARD_REPLY_MAX_CHARS } from "../../src/shared/cards";
import {
  ANNOTATION_BODY,
  ANNOTATION_DRAWING_CAPTION,
  ANNOTATION_TITLE,
} from "../fixtures/cardAnnotations";
import { fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";
import { bodyDrawn, inCardBody, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * Intent: the accepted Point at plan's place in a picture, in the viewer. The
 * arrows move a box, Shift with them sizes it and Enter opens the note; a
 * note being written keeps its words when a mark is made over it; a queued
 * mark shows numbered on its picture; a press on its note opens the
 * viewer at the mark; and a picture a revision replaced reads "This part is no
 * longer in the card". The card is the approved annotation example with its
 * real drawing, 750 by 120.
 */
const DRAWING = { width: 750, height: 120 };
const SAID = "Say which card";

test("the viewer marks a drawing by keys, keeps the queued mark on it and opens at it from its note", async () => {
  const bridge = fakeBridge(await seededHome());
  await openSize();
  await openWindow(bridge);
  const frame = await bodyDrawn(ANNOTATION_TITLE);
  await stageAtRest();
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  const { runWindowCommand } = await import("../../src/renderer/src/app/shellCommands");
  const card = useShellStore.getState().cards.find((each) => each.title === ANNOTATION_TITLE);
  if (!card) throw new Error("missing saved annotation example");
  frame.focus();
  await inCardBody(ANNOTATION_TITLE, () =>
    document.querySelector<SVGElement>("figure svg")?.focus(),
  );
  await userEvent.keyboard("{Enter}");
  const viewer = page.getByRole("dialog", { name: `Pictures from ${ANNOTATION_TITLE}` });
  await expect.element(viewer).toBeVisible();
  const pressed = () =>
    document.querySelector("[data-viewer-point-at]")?.getAttribute("aria-pressed");
  const drawnMarks = () =>
    document.querySelector("[data-picture-marks]")?.getAttribute("data-picture-marks");

  // The command's own key turns Point at on in the viewer, never in the card under it.
  expect(runWindowCommand("cards.point-at", "key")).toBe(true);
  await expect.poll(pressed).toBe("true");
  expect(useShellStore.getState().pointAtCard).toBeNull();
  // The first arrow shows the box in the picture's middle; the next ones move it, Shift sizes it.
  await userEvent.keyboard("{ArrowRight}");
  await expect.poll(drawnMarks).toBe("1");
  await userEvent.keyboard("{ArrowRight}{ArrowDown}{Shift>}{ArrowRight}{/Shift}{Enter}");
  const comment = page.getByRole("textbox", { name: NOTE_COMMENT_LABEL });
  await expect.element(comment).toBeVisible();
  const step = keyStep(DRAWING);
  expect(useShellStore.getState().annotationPick?.note).toMatchObject({
    kind: "drawing",
    excerpt: ANNOTATION_DRAWING_CAPTION,
    place: sizedBox(movedBox(movedBox(middleBox(DRAWING), step, 0), 0, step), step, 0),
  });
  // Point at turned off once it marked.
  expect(pressed()).toBe("false");

  // A mark never costs the words of the note being written (docs/card-threads.md, "Pointing at
  // a place"). Dictation may write words past a comment's limit, and that note then stays open
  // to trim: a mark on another place is not made meanwhile.
  const written = useShellStore.getState().annotationPick;
  if (!written) throw new Error("the mark opened no note");
  const long = "w".repeat(CARD_REPLY_MAX_CHARS + 1);
  useShellStore.setState({
    annotationPick: { ...written, note: { ...written.note, comment: long } },
  });
  expect(runWindowCommand("cards.point-at", "key")).toBe(true);
  await expect.poll(pressed).toBe("true");
  // The box the keys show is drawn beside the mark being written, each with the number 1.
  await userEvent.keyboard("{ArrowRight}");
  await expect.poll(drawnMarks).toBe("1 1");
  await userEvent.keyboard("{Enter}");
  await expect.poll(drawnMarks).toBe("1");
  expect(useShellStore.getState().annotationPick?.note).toMatchObject({
    place: written.note.place,
    comment: long,
  });
  expect(useShellStore.getState().replyNotes[card.id]).toBeUndefined();
  // The same place marked again is that note, with the words written so far.
  useShellStore.setState({
    annotationPick: { ...written, note: { ...written.note, comment: SAID } },
  });
  await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowDown}{Shift>}{ArrowRight}{/Shift}");
  await expect.poll(drawnMarks).toBe("1 1");
  await userEvent.keyboard("{Enter}");
  await expect.poll(pressed).toBe("false");
  expect(useShellStore.getState().annotationPick?.note).toMatchObject({
    place: written.note.place,
    comment: SAID,
  });

  await userEvent.fill(comment, SAID);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => useShellStore.getState().replyNotes[card.id]?.length).toBe(1);
  const note = useShellStore.getState().replyNotes[card.id]?.[0];
  if (!note) throw new Error("the mark queued no note");
  // The queued mark stays on its picture with its number.
  await expect.poll(drawnMarks).toBe("1");
  const drawing = () =>
    decodeURIComponent(
      document.querySelector<HTMLImageElement>("[data-picture-marks-drawn]")?.src ?? "",
    );
  const accent = () => getComputedStyle(document.body).getPropertyValue("--accent").trim();
  const before = accent();
  expect(drawing()).toContain(`stroke="${before}"`);
  useShellStore.getState().setTheme("light");
  await expect.poll(() => document.body.dataset.theme).toBe("light");
  expect(accent()).not.toBe(before);
  await expect.poll(drawing).toContain(`stroke="${accent()}"`);

  await userEvent.keyboard("{Escape}");
  await expect.element(viewer).not.toBeInTheDocument();
  await expect.element(page.getByText(NOT_SENT, { exact: true })).toBeVisible();
  expect(document.querySelector('[data-marked-copy="1"]')).not.toBeNull();
  expect(bridge.requests("inf:cards:reply")).toEqual([]);

  await userEvent.click(page.getByRole("button", { name: noteLabel(note, 1), exact: true }));
  await expect.element(viewer).toBeVisible();
  await expect.poll(drawnMarks).toBe("1");
  await userEvent.keyboard("{Escape}");
  await expect.element(viewer).not.toBeInTheDocument();

  // A revision that replaced the drawing: the note says its part is gone.
  bridge.push("inf:cards", [{ ...card, body: ANNOTATION_BODY }]);
  await expect.element(page.getByText(STALE_NOTE, { exact: true })).toBeVisible();
});

/**
 * A picture the window holds itself, as a card that carries its picture inline does. It is one
 * flat grey, so a pixel a mark covers and a pixel it leaves alone can be told apart.
 */
const GREY = [128, 128, 128];
function inlinePicture(alt: string, width: number, height: number, fill = GREY) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no drawing surface");
  context.fillStyle = `rgb(${fill.join(", ")})`;
  context.fillRect(0, 0, width, height);
  return { src: canvas.toDataURL("image/png"), alt, width, height };
}

async function decodedPicture(picture: { mimeType: string; data: string }) {
  const image = new Image();
  image.src = `data:${picture.mimeType};base64,${picture.data}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("no drawing surface");
  context.drawImage(image, 0, 0);
  return {
    size: { width: image.naturalWidth, height: image.naturalHeight },
    at: (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3),
  };
}

/**
 * Intent: the accepted Point at plan - on send the author "gets one picture per marked picture
 * with its numbered marks drawn in". The numbers' places are `cardNoteMarks.test.ts`'s; this
 * reads the pictures the window makes for a reply, from pictures it can read and one it cannot.
 */
test("a reply's marks ride one picture per marked picture, each at its own size with its marks drawn in", async () => {
  const { markedSend, rememberMarked } = await import(
    "../../src/renderer/src/cards/markedPictures"
  );
  const settings = inlinePicture("The settings screen", 320, 200);
  const meters = inlinePicture("The whole meter row", 200, 120);
  // A picture the window can no longer read: its mark still goes as words.
  const gone = { src: "data:image/png;base64,AAAA", alt: "The old chart", width: 100, height: 100 };
  const marked = (
    start: number,
    source: { alt: string; width: number; height: number },
    place: Pick<NotePlace, "box" | "lines">,
  ): CardNote => ({
    start,
    key: `img:${start}`,
    kind: "picture",
    excerpt: source.alt,
    comment: "",
    line: start + 1,
    place: { width: source.width, height: source.height, ...place },
  });
  const box = marked(1, settings, { box: { x: 40, y: 30, width: 120, height: 80 } });
  const spot = marked(2, meters, { box: { x: 100, y: 60, width: 0, height: 0 } });
  const line = marked(1, settings, {
    lines: [
      [
        { x: 200, y: 150 },
        { x: 280, y: 150 },
      ],
    ],
  });
  const lost = marked(3, gone, { box: { x: 10, y: 10, width: 40, height: 40 } });
  // A note on a whole part marks no place, so it adds no picture.
  const whole: CardNote = {
    start: 0,
    key: "p:0",
    kind: "text",
    excerpt: "The settings screen, the meter row and the transcript",
    comment: "Shorter",
    line: 1,
  };
  rememberMarked("card-1", box, settings);
  rememberMarked("card-1", spot, meters);
  rememberMarked("card-1", line, settings);
  rememberMarked("card-1", lost, gone);

  const { pictures: sent } = await markedSend("card-1", [box, whole, spot, line, lost]);
  expect(sent.map((picture) => picture.mimeType)).toEqual(["image/png", "image/png"]);
  const [first, second] = await Promise.all(sent.map(decodedPicture));
  if (!first || !second) throw new Error("missing marked picture");
  expect(first.size).toEqual({ width: 320, height: 200 });
  expect(second.size).toEqual({ width: 200, height: 120 });
  // The box's edge and the line are drawn in; inside the box and away from every mark the
  // picture is as it was.
  expect(first.at(100, 30)).not.toEqual(GREY);
  expect(first.at(240, 150)).not.toEqual(GREY);
  expect(first.at(100, 70)).toEqual(GREY);
  expect(first.at(310, 10)).toEqual(GREY);
  // The second picture carries only its own mark: the spot.
  expect(second.at(100, 60)).not.toEqual(GREY);
  expect(second.at(10, 110)).toEqual(GREY);
});

/**
 * Intent: the approved element-grab plan - a pick carries no typed value or editable content,
 * its picture included - and the review's rule that the picture a pick's note previews is the
 * one its send carries. The page is a white sign-up page 1280 by 800 whose name field the
 * outline's read placed; the pick is its Create account button.
 */
test("a picked part's picture goes cut with its fields covered, as previewed, and nowhere where they could not be placed", async () => {
  const { markedPictureCount, markedSend, rememberMarked, sentPicture } = await import(
    "../../src/renderer/src/cards/markedPictures"
  );
  const WHITE = [255, 255, 255];
  const signUp = inlinePicture("Sign up", 1280, 800, WHITE);
  const nameField = { x: 40, y: 154, width: 240, height: 28 };
  const pick: CardNote = {
    start: 0,
    key: "page",
    kind: "page",
    excerpt: "Sign up",
    comment: "Say what happens next",
    line: 1,
    place: { width: 1280, height: 800, box: { x: 40, y: 212, width: 132, height: 36 } },
    page: {
      url: "http://localhost:5173/sign-up",
      title: "Sign up",
      element: {
        tag: "button",
        selector: "#create-account",
        path: "main > form#sign-up > button#create-account",
        html: '<button id="create-account" type="submit">Create account</button>',
        text: "Create account",
        role: "button",
        name: "Create account",
        box: { x: 40, y: 212, width: 132, height: 36 },
        styles: {},
      },
    },
  };
  rememberMarked("card-2", pick, { ...signUp, covers: [nameField] });
  const sent = await markedSend("card-2", [pick]);
  expect(sent.pictures).toHaveLength(1);
  const [picture] = sent.pictures;
  if (!picture) throw new Error("missing picked picture");
  const cut = await decodedPicture(picture);
  // Cut to 320 by 200 round the button, from the page's top left corner 0,130.
  expect(cut.size).toEqual({ width: 320, height: 200 });
  expect(sent.notes[0]?.place).toEqual({
    width: 320,
    height: 200,
    box: { x: 40, y: 82, width: 132, height: 36 },
  });
  // The name field, at 40,24 to 280,52 in the cut, is filled one flat color; the page beside it is as it was.
  const covered = cut.at(150, 38);
  expect(covered).not.toEqual(WHITE);
  expect(cut.at(45, 27)).toEqual(covered);
  expect(cut.at(275, 49)).toEqual(covered);
  expect(cut.at(300, 10)).toEqual(WHITE);
  expect(cut.at(300, 190)).toEqual(WHITE);
  // The note's preview is that very picture.
  const preview = await sentPicture("card-2", [], pick);
  expect(preview !== "withheld" && preview?.data).toBe(picture.data);

  // A page whose fields the read could not place: the pick goes as words alone.
  rememberMarked("card-3", pick, signUp);
  expect(markedPictureCount("card-3", [pick])).toBe(0);
  expect(await markedSend("card-3", [pick])).toEqual({ notes: [pick], pictures: [] });
  expect(await sentPicture("card-3", [], pick)).toBe("withheld");
});
