import { cutOf, type DrawnMark, marksSource, placeInCut } from "@shared/cardNoteMarks";
import { type CardNote, markKey, markNumbers, type PlaceBox } from "@shared/cardNotes";
import { CARD_PICTURE_HOST, parseCardPictureFileName } from "@shared/cardPictures";
import { TURN_IMAGE_MAX_BYTES, type TurnImage } from "@shared/cards";
import { APP_FRAME_SCHEME } from "@shared/csp";
import { markLook } from "../design/cards/PictureMarks";

/**
 * The pictures the captain marked, in this window only (docs/card-threads.md,
 * "Pointing at a place"): which picture each queued mark was made on, for the
 * queued note's small copy and for the one picture per marked picture a reply
 * carries. Nothing here is sent or kept until the captain sends: the marked
 * picture is drawn at that moment, from the picture as it was marked.
 */

/**
 * A picture as the viewer or the Browser tab showed it when it was marked. `shows` is set on a
 * page's picture taken while the captain holds its browser: sending it shows the crewmate a page
 * it cannot see now, which the note's popover says.
 */
export type MarkedSource = {
  src: string;
  alt: string;
  width: number;
  height: number;
  shows?: true;
  /** The task whose page it is, which a pick told to the first mate names (`TellFirstMate`). */
  task?: string;
  /**
   * Where a page's picture shows a typed field, an editable part or a key, in the picture's own
   * pixels (`covers` on the outline's read): filled in before a picture with a picked part on it
   * goes anywhere. Absent where the read could not place them, so that picture goes nowhere.
   */
  covers?: readonly PlaceBox[];
  /**
   * The picture a hold of a page painted, one id each time it paints one: its marks go as one
   * picture, so a page held twice as it was is two pictures, each with its own covers.
   */
  shot?: string;
};

/** Which picture a mark was made on: the picture a hold painted, or the picture itself. */
export function pictureOf(source: MarkedSource): string {
  return source.shot ?? source.src;
}

const sources = new Map<string, MarkedSource>();

/** `owner` is whose queue the note is in: a card's id, or a page's own queue. */
const idOf = (owner: string, note: CardNote) =>
  JSON.stringify([owner, note.key, note.start, markKey(note)]);

/** The queue of a running page with no card beside it: its notes leave from the crewmate's message box. */
export function pageQueue(taskId: string): string {
  return `page:${taskId}`;
}

/**
 * The queue beside a task's page whose notes go to the first mate (docs/task-browser.md, "To"):
 * they leave as words with the captain's own, and no picture of the page goes with them.
 */
export function firstmateQueue(taskId: string): string {
  return `firstmate:${taskId}`;
}

export function rememberMarked(owner: string, note: CardNote, source: MarkedSource): void {
  sources.set(idOf(owner, note), source);
}

export function markedSource(owner: string, note: CardNote): MarkedSource | undefined {
  return note.place ? sources.get(idOf(owner, note)) : undefined;
}

/**
 * Which hold of a page a mark was made on, and for a pick the node it resolved there. Kept apart
 * from the picture for every lane, the First mate's too, which keeps no picture of the page: the
 * same pick on the same hold reopens its queued note, and each queued mark is drawn on its hold.
 */
export type MarkedHold = { shot: string; part?: string };

const holds = new Map<string, MarkedHold>();

export function rememberHold(owner: string, note: CardNote, hold: MarkedHold): void {
  holds.set(idOf(owner, note), hold);
}

export function markedHold(owner: string, note: CardNote): MarkedHold | undefined {
  return note.place ? holds.get(idOf(owner, note)) : undefined;
}

/** Forget the pictures of notes no longer queued under `owner`; `kept` are the ones still there. */
export function forgetMarked(owner: string, kept: readonly CardNote[]): void {
  const live = new Set(kept.map((note) => idOf(owner, note)));
  const prefix = `${JSON.stringify(owner)},`;
  for (const kept of [sources, holds]) {
    for (const id of kept.keys()) {
      if (id.startsWith(`[${prefix}`) && !live.has(id)) kept.delete(id);
    }
  }
}

/**
 * One picture a reply carries, as the popover previews it and every send draws it: the picture,
 * its numbered marks, the part it is cut to, and what it fills in.
 */
type MarkedGroup = {
  source: MarkedSource;
  marks: DrawnMark[];
  /** The part of the picture a reply carries, where every mark on it is a picked element (`cutOf`). */
  cut?: PlaceBox;
  /** Filled in before it goes anywhere, where a mark on it is a picked element (`MarkedSource.covers`). */
  covers?: readonly PlaceBox[];
  /** A picked element's picture whose typed fields and keys could not be placed: it goes nowhere. */
  withheld?: true;
};

/** The queued marks of one queue, picture by picture, in the order each picture was first marked. */
export function markedGroups(owner: string, notes: readonly CardNote[]): MarkedGroup[] {
  const numbers = markNumbers(notes);
  const groups = new Map<string, MarkedGroup & { picks: number }>();
  notes.forEach((note, at) => {
    const source = markedSource(owner, note);
    const number = numbers[at];
    if (!source || !note.place || number === undefined) return;
    const group = groups.get(pictureOf(source)) ?? { source, marks: [], picks: 0 };
    group.marks.push({ number, place: note.place });
    if (note.page?.element) group.picks += 1;
    groups.set(pictureOf(source), group);
  });
  return [...groups.values()].map(({ picks, ...group }): MarkedGroup => {
    // A picture with no picked element on it goes as it always has.
    if (picks === 0) return group;
    const covers = group.source.covers;
    if (!covers) return { ...group, withheld: true };
    const cut =
      picks === group.marks.length
        ? cutOf(
            group.source,
            group.marks.map((mark) => mark.place),
          )
        : undefined;
    return { ...group, covers, ...(cut ? { cut } : {}) };
  });
}

/** How many pictures the queue's marks will add to its message. */
export function markedPictureCount(owner: string, notes: readonly CardNote[]): number {
  return markedGroups(owner, notes).filter((group) => !group.withheld).length;
}

const PICTURE_PREFIX = `${APP_FRAME_SCHEME}://${CARD_PICTURE_HOST}/`;

function decoded(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error());
    image.src = src;
  });
}

/**
 * A picture this window may read the pixels of. A card's own picture is asked of the core by its
 * minted name, as a view's frames ask (`inf:cards:picture`): the frame scheme's copy is another
 * origin's, which a drawing surface refuses to give back. A `data:` picture is the window's own.
 */
export async function readable(src: string): Promise<HTMLImageElement> {
  if (!src.startsWith(PICTURE_PREFIX)) return decoded(src);
  const name = src.slice(PICTURE_PREFIX.length);
  if (!parseCardPictureFileName(name)) throw new Error();
  const { contentType, data } = await window.infinitary.cards.picture(name);
  return decoded(`data:${contentType};base64,${data}`);
}

export function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error());
    reader.readAsDataURL(blob);
  });
}

/**
 * One marked picture: the picture at its own size, or the part it is cut to, with what it fills
 * in filled and its numbered marks drawn in. It throws when the picture cannot be read or
 * written; a send then leaves that picture out.
 */
async function markedPicture(group: MarkedGroup, name: string): Promise<TurnImage> {
  const { source, marks, cut, covers } = group;
  const whole = { x: 0, y: 0, width: source.width, height: source.height };
  const part = cut ?? whole;
  const size = { width: part.width, height: part.height };
  const shown = cut
    ? marks.map((mark) => ({ ...mark, place: placeInCut(mark.place, cut) }))
    : marks;
  const [picture, drawn] = await Promise.all([
    readable(source.src),
    decoded(marksSource(size, shown, markLook())),
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error();
  // A picture decoded at another size than it was marked at is cut in proportion.
  const scaleX = picture.naturalWidth / source.width || 1;
  const scaleY = picture.naturalHeight / source.height || 1;
  context.drawImage(
    picture,
    part.x * scaleX,
    part.y * scaleY,
    part.width * scaleX,
    part.height * scaleY,
    0,
    0,
    size.width,
    size.height,
  );
  // What may be someone's typed words or a key is filled before the marks go on top: first in an
  // opaque ink, so a theme whose muted ink lets light through shows nothing under it.
  const tokens = getComputedStyle(document.body);
  // i18n-exempt: color values
  for (const ink of ["#000", tokens.getPropertyValue("--fg-3").trim() || "GrayText"]) {
    context.fillStyle = ink;
    for (const cover of covers ?? []) {
      context.fillRect(cover.x - part.x, cover.y - part.y, cover.width, cover.height);
    }
  }
  context.drawImage(drawn, 0, 0, size.width, size.height);
  const write = (type: string, quality?: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  // A PNG keeps every pixel; one too big for a message goes as a JPEG instead.
  let blob = await write("image/png");
  if (!blob || blob.size > TURN_IMAGE_MAX_BYTES) blob = await write("image/jpeg", 0.85);
  if (!blob || blob.size > TURN_IMAGE_MAX_BYTES) throw new Error();
  const png = blob.type === "image/png";
  return {
    mimeType: png ? "image/png" : "image/jpeg",
    data: await base64Of(blob),
    name: `${name}.${png ? "png" : "jpg"}`,
  };
}

/**
 * What a reply's marks carry: one picture per marked picture, each drawn as `markedGroups`
 * describes it, and the notes, each on a picture that went cut placed in that cut picture, so
 * its words and the picture agree. A picture this window can no longer read, or one withheld,
 * is left out, and its notes keep their place on the whole picture. The queue keeps each place
 * on the whole picture, which a refused send puts back.
 *
 * Which picture each note was marked on is read now, before the caller clears the queue.
 */
export async function markedSend(
  owner: string,
  notes: readonly CardNote[],
): Promise<{ notes: CardNote[]; pictures: TurnImage[] }> {
  const groups = markedGroups(owner, notes);
  const on = notes.map((note) => {
    const source = markedSource(owner, note);
    return source ? pictureOf(source) : undefined;
  });
  const drawn = await Promise.all(
    groups.map((group, at) =>
      group.withheld ? undefined : markedPicture(group, `marked-${at + 1}`).catch(() => undefined),
    ),
  );
  const cuts = new Map<string, PlaceBox>();
  groups.forEach((group, at) => {
    if (group.cut && drawn[at]) cuts.set(pictureOf(group.source), group.cut);
  });
  return {
    notes: notes.map((note, at) => {
      const cut = note.place ? cuts.get(on[at] ?? "") : undefined;
      return cut && note.place ? { ...note, place: placeInCut(note.place, cut) } : note;
    }),
    pictures: drawn.filter((picture): picture is TurnImage => picture !== undefined),
  };
}

/**
 * The picture a note's popover shows: exactly the one its queue's send would carry for the
 * picture the note is on, with `note` queued, or withheld where no picture would go.
 */
export async function sentPicture(
  owner: string,
  notes: readonly CardNote[],
  note: CardNote,
): Promise<TurnImage | "withheld" | undefined> {
  const source = markedSource(owner, note);
  if (!source) return undefined;
  const queued = notes.some((each) => idOf(owner, each) === idOf(owner, note))
    ? notes.map((each) => (idOf(owner, each) === idOf(owner, note) ? note : each))
    : [...notes, note];
  const group = markedGroups(owner, queued).find(
    (each) => pictureOf(each.source) === pictureOf(source),
  );
  if (!group) return undefined;
  if (group.withheld) return "withheld";
  return markedPicture(group, "marked").catch(() => undefined);
}
