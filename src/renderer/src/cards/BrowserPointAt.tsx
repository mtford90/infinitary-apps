import {
  type DrawnMark,
  keyStep,
  middleBox,
  movedBox,
  type PictureSize,
  sizedBox,
} from "@shared/cardNoteMarks";
import {
  type CardNote,
  markKey,
  markNumbers,
  type NotePlace,
  PAGE_NOTE_KEY,
  PAGE_NOTE_KIND,
  type PlaceBox,
  placeBounds,
  placeKey,
} from "@shared/cardNotes";
import { TURN_IMAGES_MAX } from "@shared/cards";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type {
  PageElement,
  PageElementAnswer,
  PageElementAsk,
  PageElementQuestion,
  PageElementRef,
  PageElementStep,
} from "@shared/pageElement";
import type { TaskBrowserFrame, TaskBrowserPlace } from "@shared/taskBrowser";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { takesPictureSets } from "../app/composer";
import { useCommandKeys } from "../app/keyHints";
import { useShellStore } from "../app/store";
import { IconButton } from "../design";
import {
  type ClientBox,
  type MarkTool,
  PictureMarks,
  placeClientBox,
} from "../design/cards/PictureMarks";
import { NO_NOTES } from "./AnnotationControls";
import { sameNote, settleAnnotation } from "./annotationBridge";
import {
  markedGroups,
  markedHold,
  pictureOf,
  rememberHold,
  rememberMarked,
} from "./markedPictures";

/**
 * Point at on the Browser tab (docs/task-browser.md, "Pointing at a page"; the
 * design skill's `components/cards/TaskBrowser`): it holds the newest picture
 * of the task's page still, and the captain marks a place on it - a spot, a
 * box or a freehand line by pointer, or a thing the page's outline names by
 * the arrow keys. The mark becomes a note written in the same popover a
 * card's note is, queued in the list of the card beside the page or, with no
 * card there, in the crewmate's message box.
 *
 * Nothing leaves the window before the captain sends: the held picture is one
 * this window already has, and the page's outline is read once, when the
 * picture is held, through the read every view may ask (`inf:browser:places`).
 *
 * Its Part of the page tool (docs/task-browser.md, "Picking an element") lights the
 * page's element under the pointer or the arrow keys' step, read by the host
 * from the page itself (`inf:browser:element`), and a pick's note carries what
 * the host read of it. It stays on after each pick, for several.
 */

/** Point at's tools: a box or spot, a freehand line, or an element of the page. */
export type PageTool = MarkTool | "element";

/** The picture a hold keeps still, and how that hold shows another in its place. */
export type HeldFrame = {
  frame: TaskBrowserFrame;
  current: () => boolean;
  /**
   * Paints a PNG, as base64, in the held picture's place until this hold ends: true once it is
   * painted, false when it does not decode or this hold ended first, which leaves the canvas as
   * it was.
   */
  show: (png: string) => Promise<boolean>;
};

/** The page's pictures as the view paints them, and the hold Point at puts on them. */
export type WatchedPage = {
  canvas: (node: HTMLCanvasElement | null) => void;
  /** Holds the picture shown still and answers it, or lets the newest through again. */
  hold: (on: boolean) => HeldFrame | null;
};

/** The picture Point at holds: the page as it was shown, and what its outline names on it. */
export type HeldPage = {
  src: string;
  /**
   * The picture this hold painted: a new id each time it paints one, so a page held again as it
   * was is another picture, whose marks and picks are its own (`MarkedSource.shot`).
   */
  shot: string;
  size: PictureSize;
  /** In the held picture's own pixels; none until the outline is read, or where it cannot be. */
  places: TaskBrowserPlace[];
  /**
   * The page's address and title as its crewmate's own reads give them: only the outline's read
   * answers those, so where it cannot the note names the page's site alone.
   */
  page: { url: string; title: string };
  /** The size the page is laid out at, which the host's element reads are measured in. */
  laidOut?: PictureSize;
  /** Its elements can be picked: the host answers `inf:browser:element` for it. */
  elements?: true;
  /** The address and title a pick's note names the page by, every key hidden (`elementPage`). */
  elementPage?: { url: string; title: string };
  /**
   * The document the outline was read from, which every element read names: the host answers
   * none once the page shows another, so nothing read of a later page lands on this picture.
   */
  document?: string;
  /**
   * Where the held picture shows a typed field, an editable part or a key, in its own pixels:
   * filled in before a picture with a picked part on it goes anywhere (`MarkedSource.covers`).
   * None where the read could not place them all.
   */
  covers?: PlaceBox[];
};

export type PagePointAt = {
  taskId: string;
  held: HeldPage | null;
  on: boolean;
  tool: PageTool;
  setTool: (tool: PageTool) => void;
  /** Holds the picture shown now, of the page on this site; false when the view has none yet. */
  start: (site: string) => boolean;
  end: () => void;
  /** The held page with its outline, once the one read of it has answered. */
  read: () => Promise<HeldPage | null>;
};

export function usePagePointAt(taskId: string, watch: WatchedPage): PagePointAt {
  const [held, setHeld] = useState<HeldPage | null>(null);
  const [tool, setTool] = useState<PageTool>("box");
  const reading = useRef<Promise<HeldPage> | null>(null);

  const end = useCallback(() => {
    watch.hold(false);
    reading.current = null;
    setHeld(null);
  }, [watch]);

  const start = useCallback(
    (site: string) => {
      const holding = watch.hold(true);
      if (!holding) {
        watch.hold(false);
        return false;
      }
      const { frame } = holding;
      const first: HeldPage = {
        src: `data:image/jpeg;base64,${frame.data}`,
        shot: crypto.randomUUID(),
        size: { width: frame.width, height: frame.height },
        places: [],
        page: { url: site.slice(0, 2_048), title: "" },
      };
      setHeld(first);
      const read = window.infinitary.browser
        .places(taskId)
        .then(async (answer): Promise<HeldPage> => {
          if (!answer.ok) return first;
          // Part of the page holds the picture the host took while the page held still, which
          // its covers and every element read match; the streamed one may be of a moment
          // before. Its parts are offered only once that picture is the one painted for this
          // hold, so the captain never points at another; a page offering none, or a picture
          // that does not paint, keeps the streamed picture with no parts, for a box or a line.
          const offered =
            answer.elements && answer.document && answer.elementPage ? answer.picture : undefined;
          const shot = offered && (await holding.show(offered.data)) ? offered : undefined;
          if (!shot && !holding.current()) return first;
          const shown: HeldPage = shot
            ? {
                ...first,
                src: `data:image/png;base64,${shot.data}`,
                shot: crypto.randomUUID(),
                size: { width: shot.width, height: shot.height },
              }
            : first;
          const x = shown.size.width / answer.width;
          const y = shown.size.height / answer.height;
          return {
            ...shown,
            page: { url: answer.url, title: answer.title },
            laidOut: { width: answer.width, height: answer.height },
            ...(shot
              ? {
                  elements: true as const,
                  document: answer.document,
                  elementPage: answer.elementPage,
                }
              : {}),
            // A cover grows to whole pixels outward, so none of what it covers shows past it.
            ...(shot && answer.covers
              ? {
                  covers: answer.covers.map((cover) => {
                    const left = Math.floor(cover.x * x);
                    const top = Math.floor(cover.y * y);
                    return {
                      x: left,
                      y: top,
                      width: Math.ceil((cover.x + cover.width) * x) - left,
                      height: Math.ceil((cover.y + cover.height) * y) - top,
                    };
                  }),
                }
              : {}),
            places: answer.places.map((place) => ({
              ...place,
              x: Math.round(place.x * x),
              y: Math.round(place.y * y),
              width: Math.max(1, Math.round(place.width * x)),
              height: Math.max(1, Math.round(place.height * y)),
            })),
          };
        })
        .catch(() => first);
      reading.current = read;
      void read.then((whole) => {
        if (reading.current === read) setHeld(whole);
      });
      return true;
    },
    [taskId, watch],
  );

  // The picture is let go with the view, and with the task it showed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another task's page is another picture
  useEffect(() => end, [taskId, end]);

  const read = useCallback(async () => {
    const asked = reading.current;
    if (!asked) return null;
    const whole = await asked;
    return reading.current === asked ? whole : null;
  }, []);

  // A page whose elements cannot be picked marks with a box.
  const shown: PageTool = tool === "element" && held && !held.elements ? "box" : tool;
  return { taskId, held, on: held !== null, tool: shown, setTool, start, end, read };
}

/** Whether the queue's message has no room for the held picture: each marked picture rides it as one. */
function useFull(owner: string, held: HeldPage | null): boolean {
  const notes = useShellStore((s) => s.replyNotes[owner] ?? NO_NOTES);
  const attached = useShellStore((s) => s.replyImages[owner]?.length ?? 0);
  // With a whole set, a mark is weighed only once drawn, at the send (`sendReply`).
  const sets = useShellStore(takesPictureSets);
  if (!held || sets) return false;
  const groups = markedGroups(owner, notes);
  return (
    !groups.some((group) => pictureOf(group.source) === held.shot) &&
    groups.filter((group) => !group.withheld).length + attached >= TURN_IMAGES_MAX
  );
}

const ICON = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;
const PRESSED: React.CSSProperties = { flexShrink: 0, background: "var(--accent-dim)" };
const RESTING: React.CSSProperties = { flexShrink: 0 };

/** Point at in the Browser tab's row, with its tools while it is on. */
export function PagePointAtButton({
  point,
  site,
  off,
}: {
  point: PagePointAt;
  /** The site of the page shown now, as the view names it. */
  site: string;
  /** Why it cannot be pressed now, in words: changes are off. */
  off?: string | undefined;
}) {
  const keys = useCommandKeys("cards.point-at");
  return (
    <>
      {point.on &&
        (
          [
            [
              "box",
              m.cardNoteToolBox(),
              <rect key="box" x="4.5" y="6.5" width="15" height="11" rx="1.5" />,
            ],
            ["line", m.cardNoteToolLine(), <path key="line" d="M4 16c2.5-7 5-7 7-2s4.5 5 9-6" />],
            ...(point.held?.elements
              ? ([
                  [
                    "element",
                    m.cardNoteToolPart(),
                    <path
                      key="element"
                      d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15M9 9h6v6H9z"
                    />,
                  ],
                ] as const)
              : []),
          ] as const
        ).map(([tool, label, glyph]) => (
          <IconButton
            key={tool}
            label={label}
            data-browser-tool={tool}
            aria-pressed={point.tool === tool}
            tone={point.tool === tool ? "accent" : "neutral"}
            onClick={() => point.setTool(tool)}
            style={point.tool === tool ? PRESSED : RESTING}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" {...ICON} aria-hidden="true">
              {glyph}
            </svg>
          </IconButton>
        ))}
      <IconButton
        label={m.cardNotePointAt()}
        restWords={off}
        off={off !== undefined}
        keys={keys.keys}
        aria-keyshortcuts={keys["aria-keyshortcuts"]}
        data-key-command={keys["data-key-command"]}
        data-browser-point-at=""
        aria-pressed={point.on}
        tone={point.on ? "accent" : "neutral"}
        onClick={() => {
          if (off !== undefined) return;
          if (point.on) point.end();
          else point.start(site);
        }}
        style={point.on ? PRESSED : RESTING}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" {...ICON} aria-hidden="true">
          <path d="m4 4 7.07 17 2.51-7.39L21 11.07 4 4z" />
        </svg>
      </IconButton>
    </>
  );
}

/** What the foot line says while the page is held: how to mark, or why no more marks fit. */
export function PagePointAtHint({ point, owner }: { point: PagePointAt; owner: string }) {
  const full = useFull(owner, point.held);
  const words = full
    ? m.cardNotePicturesFull({ max: formatNumber(TURN_IMAGES_MAX) })
    : point.tool === "line"
      ? m.cardNoteMarkHintLine()
      : point.tool === "element"
        ? m.cardNotePartHint()
        : m.cardNotePageHint();
  return (
    <span
      role="status"
      data-browser-point-hint=""
      title={words}
      style={{
        flex: 1,
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        color: "var(--fg-2)",
      }}
    >
      {words}
    </span>
  );
}

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const boxOf = (size: PictureSize, entry: TaskBrowserPlace): NotePlace => ({
  width: size.width,
  height: size.height,
  box: { x: entry.x, y: entry.y, width: entry.width, height: entry.height },
});

/**
 * The smallest thing the page names around a mark's middle: what the note says it is on.
 * `scale` takes the mark's picture's pixels to those the places are in.
 */
function under(
  places: readonly TaskBrowserPlace[],
  place: NotePlace,
  scale = { x: 1, y: 1 },
): TaskBrowserPlace | undefined {
  const bounds = placeBounds(place);
  const x = (bounds.x + bounds.width / 2) * scale.x;
  const y = (bounds.y + bounds.height / 2) * scale.y;
  let found: TaskBrowserPlace | undefined;
  for (const each of places) {
    if (x < each.x || y < each.y || x > each.x + each.width || y > each.y + each.height) continue;
    if (!found || each.width * each.height < found.width * found.height) found = each;
  }
  return found;
}

/** The element Part of the page lights: the host's number for it, its place on the held picture, and its label. */
type LitElement = { ref: PageElementRef; place: NotePlace; label: string };

const STEPS: Record<string, PageElementStep> = {
  ArrowUp: "parent",
  ArrowDown: "child",
  ArrowLeft: "previous",
  ArrowRight: "next",
};

/** An element's box, read in the page's own pixels, as a place on the held picture. */
function elementPlace(held: HeldPage, answer: Extract<PageElementAnswer, { ok: true }>): NotePlace {
  const { size } = held;
  const x = size.width / answer.width;
  const y = size.height / answer.height;
  const left = Math.min(size.width - 1, Math.max(0, Math.round(answer.box.x * x)));
  const top = Math.min(size.height - 1, Math.max(0, Math.round(answer.box.y * y)));
  return {
    width: size.width,
    height: size.height,
    box: {
      x: left,
      y: top,
      width: Math.max(1, Math.min(size.width - left, Math.round(answer.box.width * x))),
      height: Math.max(1, Math.min(size.height - top, Math.round(answer.box.height * y))),
    },
  };
}

/** Whether an element read measured the page at the size the held picture shows it. */
function measuredOn(held: HeldPage, answer: Extract<PageElementAnswer, { ok: true }>): boolean {
  return answer.width === held.laidOut?.width && answer.height === held.laidOut?.height;
}

/**
 * Part of the page's reads of the page: one at a time, and a newer ask waiting replaces an
 * older one, so a moving pointer never queues reads. Each names the held picture's document,
 * and an answer to an ask made before the picture or the tool changed, or one measured at
 * another size than the picture's, lights nothing.
 */
function useElementReads(taskId: string, held: HeldPage | null, on: boolean) {
  const [lit, setLit] = useState<LitElement | null>(null);
  const flight = useRef<{ busy: boolean; next: PageElementAsk | null; round: number }>({
    busy: false,
    next: null,
    round: 0,
  });
  const shot = held?.shot;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another picture or tool starts again
  useEffect(() => {
    flight.current.round += 1;
    flight.current.next = null;
    setLit(null);
  }, [shot, on]);

  const answered = useCallback(
    (answer: PageElementAnswer, asked: PageElementAsk, round: number) => {
      if (round !== flight.current.round || !held) return;
      if (answer.ok && !measuredOn(held, answer)) return;
      if (answer.ok)
        setLit({ ref: answer.ref, place: elementPlace(held, answer), label: answer.label });
      // Nothing under the pointer lights nothing; a step that leads nowhere keeps what is lit.
      else if ("at" in asked) setLit(null);
    },
    [held],
  );

  const shownDocument = held?.document;
  const ask = useCallback(
    (question: PageElementQuestion) => {
      if (!shownDocument) return;
      const asked: PageElementAsk = { ...question, document: shownDocument };
      const now = flight.current;
      if (now.busy) {
        now.next = asked;
        return;
      }
      now.busy = true;
      void (async () => {
        let current: PageElementAsk | null = asked;
        while (current) {
          const round = now.round;
          const answer = await window.infinitary.browser
            .element(taskId, current)
            .catch((): PageElementAnswer => ({ ok: false }));
          answered(answer, current, round);
          current = now.next;
          now.next = null;
        }
        now.busy = false;
      })();
    },
    [taskId, answered, shownDocument],
  );
  /** Which picture and tool the reads are for now: an answer to an earlier one is dropped. */
  const round = useCallback(() => flight.current.round, []);

  return { lit, setLit, ask, round };
}

/**
 * The held picture's marks over the page, and the surface that makes one. It sits over the
 * view's canvas, which shows the held picture, and takes the pointer and the keys while it is
 * up, so nothing reaches the page.
 */
export function PagePointAtLayer({
  point,
  owner,
  canvas,
  shows,
  pictures = true,
  openColumn,
}: {
  point: PagePointAt;
  /** Whose queue a note joins: the card beside the page, else the page's own (`pageQueue`). */
  owner: string;
  canvas: HTMLCanvasElement | null;
  /** The captain holds the browser, so the picture shows its crewmate a page it cannot see now. */
  shows: boolean;
  /**
   * Whether a note keeps its marked picture to send. The first mate's notes keep none: they
   * leave as their lines, and no picture of the page goes to it (docs/task-browser.md, "To").
   */
  pictures?: boolean;
  /** Opens the column beside the page, where the note is written and waits. */
  openColumn: () => void;
}) {
  const held = point.held;
  const notes = useShellStore((s) => s.replyNotes[owner] ?? NO_NOTES);
  const writing = useShellStore((s) =>
    s.annotationPick?.cardId === owner && s.annotationPick.note.page
      ? s.annotationPick.note
      : undefined,
  );
  const sending = useShellStore((s) => s.sendingReplies[owner] === true);
  const full = useFull(owner, held);
  const picking = point.tool === "element" && held?.elements === true;
  const elements = useElementReads(point.taskId, held, picking);
  /** Where the pointer last was over the picture, in the page's own pixels: where a first arrow lights. */
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const layer = useRef<HTMLDivElement | null>(null);
  /** Which of the outline's things the arrows stepped to. */
  const [stepped, setStepped] = useState<number | null>(null);
  /** A box the keys moved or sized freely. */
  const [keyBox, setKeyBox] = useState<NotePlace | null>(null);
  const [at, setAt] = useState<{ left: number; top: number; width: number; height: number }>();

  // Over the canvas wherever it is drawn: fitted to its room, or at its own size and scrolled.
  useLayoutEffect(() => {
    if (!canvas) return;
    const measure = () =>
      setAt({
        left: canvas.offsetLeft,
        top: canvas.offsetTop,
        width: canvas.clientWidth,
        height: canvas.clientHeight,
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    if (canvas.parentElement) observer.observe(canvas.parentElement);
    return () => observer.disconnect();
  }, [canvas]);

  // The keys are the layer's while it is up, off whichever control turned Point at on.
  const shot = held?.shot;
  const drawn = at !== undefined;
  useEffect(() => {
    if (shot && drawn) root.current?.focus();
    setStepped(null);
    setKeyBox(null);
  }, [shot, drawn]);
  // A tool chosen from the keyboard gives the keys back to the picture, for its arrows. Shift
  // and an arrow choose the box themselves, keeping the box they sized.
  const tool = point.tool;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another tool asks again
  useEffect(() => {
    if (root.current && !root.current.contains(document.activeElement)) root.current.focus();
  }, [tool]);

  // Point at ends once its note is queued or put away, and the live pictures resume. Part of
  // the page stays on for the next pick, with the keys back on the picture, unless the note
  // went on to the first mate's message box, which then has the keys.
  const wrote = useRef<number | null>(null);
  const { end } = point;
  useEffect(() => {
    const asked = useShellStore.getState().focusRequest;
    if (writing) wrote.current ??= asked;
    else if (wrote.current !== null) {
      const elsewhere = asked !== wrote.current;
      wrote.current = null;
      if (!picking || elsewhere) end();
      else requestAnimationFrame(() => root.current?.focus());
    }
  }, [writing, end, picking]);

  if (!held || !at) return null;
  const { size, places } = held;
  const numbers = markNumbers(notes);
  const marks: DrawnMark[] = notes.flatMap((note, index) =>
    note.page &&
    note.place &&
    markedHold(owner, note)?.shot === held.shot &&
    !(writing && sameNote(note, writing))
      ? [{ number: numbers[index] as number, place: note.place }]
      : [],
  );
  const queuedAt = writing ? notes.findIndex((note) => sameNote(note, writing)) : -1;
  const next =
    queuedAt >= 0
      ? (numbers[queuedAt] as number)
      : numbers.filter((number) => number !== undefined).length + 1;
  const entry = stepped === null ? undefined : places[stepped];
  const lit =
    writing?.place ??
    (picking ? elements.lit?.place : (keyBox ?? (entry ? boxOf(size, entry) : undefined)));
  // A part just picked stays lit for the arrows to step from, drawn once, as its own mark.
  const litMarked =
    lit !== undefined && !writing && marks.some((mark) => placeKey(mark.place) === placeKey(lit));
  if (lit && !litMarked) marks.push({ number: next, place: lit, lit: true });
  const laidOut = held.laidOut ?? size;

  /** A point of the picture in the window, in the page's own pixels. */
  const onPage = (clientX: number, clientY: number) => {
    const drawnAt = layer.current?.getBoundingClientRect();
    if (!drawnAt || drawnAt.width === 0 || drawnAt.height === 0) return undefined;
    return {
      x: Math.max(0, ((clientX - drawnAt.left) / drawnAt.width) * laidOut.width),
      y: Math.max(0, ((clientY - drawnAt.top) / drawnAt.height) * laidOut.height),
    };
  };

  /**
   * The host's whole read of the element, then its note, written as a mark's is. A pick asked
   * for an earlier picture or tool (`round`) marks nothing.
   */
  const pick = async (ref: PageElementRef, round = elements.round()) => {
    const shownDocument = held.document;
    if (sending || full || !layer.current || !shownDocument) return;
    const answer = await window.infinitary.browser
      .element(point.taskId, { pick: ref, document: shownDocument })
      .catch((): PageElementAnswer => ({ ok: false }));
    if (round !== elements.round() || !answer.ok || !answer.element || !layer.current) return;
    if (!measuredOn(held, answer)) return;
    const place = elementPlace(held, answer);
    elements.setLit({ ref: answer.ref, place, label: answer.label });
    await mark(
      place,
      placeClientBox(place, layer.current.getBoundingClientRect()),
      undefined,
      answer.element,
      JSON.stringify([shownDocument, answer.ref.frame, answer.ref.node]),
    );
  };

  const mark = async (
    drawn: NotePlace,
    box: ClientBox,
    named?: TaskBrowserPlace,
    element?: PageElement,
    part?: string,
  ) => {
    if (sending || full) return;
    // The outline's one read, which the mark's name and the page's address come from.
    const whole = await point.read();
    // Point at ended while the outline was read: the picture is no longer held.
    if (!whole) return;
    // A picked part is named only as the host read it (`pageGrab.ts`), never by the outline,
    // whose names may come from what was typed. A mark made on the streamed picture before the
    // checked one replaced it is scaled to the checked one's pixels, which the places are in.
    const on = element
      ? element.role
        ? { role: element.role, name: element.name }
        : undefined
      : (named ??
        under(whole.places, drawn, {
          x: whole.size.width / size.width,
          y: whole.size.height / size.height,
        }));
    // A pick's note names the page with every key hidden (`elementPage`).
    const page = element ? whole.elementPage : whole.page;
    if (!page) return;
    // The same mark again - the same place, or the same node picked there on the same picture
    // of this hold - is the queued note it already is, with its words and, for a pick, its id.
    const place = placeKey(drawn);
    const queued = useShellStore.getState().replyNotes[owner]?.find((note) => {
      if (!element) return note.page !== undefined && markKey(note) === place;
      const hold = markedHold(owner, note);
      return (
        note.page?.pick !== undefined &&
        part !== undefined &&
        hold?.part === part &&
        hold.shot === held.shot &&
        placeKey(note.place) === place
      );
    });
    const note: CardNote = {
      ...(queued ?? {
        kind: PAGE_NOTE_KIND,
        key: PAGE_NOTE_KEY,
        start: 0,
        line: 1,
        // The page's title is the note's excerpt, as a picture's caption is.
        excerpt: (page.title || page.url).slice(0, 240),
        comment: "",
      }),
      place: drawn,
      page: {
        ...page,
        ...(on ? { under: { role: on.role, name: on.name } } : {}),
        ...(element ? { element, pick: queued?.page?.pick ?? crypto.randomUUID() } : {}),
      },
    };
    // A note still open is kept first; one whose words are past their limit stays open to trim.
    const open = useShellStore.getState().annotationPick;
    const same = open?.cardId === owner && sameNote(open.note, note);
    if (open && !same && !settleAnnotation()) return;
    rememberHold(owner, note, { shot: held.shot, ...(element && part ? { part } : {}) });
    if (pictures)
      rememberMarked(owner, note, {
        src: held.src,
        alt: page.title || page.url,
        width: size.width,
        height: size.height,
        ...(shows ? { shows: true as const } : {}),
        task: point.taskId,
        ...(whole.shot === held.shot && whole.covers ? { covers: whole.covers } : {}),
        shot: held.shot,
      });
    setStepped(null);
    setKeyBox(null);
    openColumn();
    useShellStore.setState({
      annotationPick: {
        cardId: owner,
        // The place being written, marked again, keeps the words written so far.
        note: open && same ? { ...note, comment: open.note.comment } : note,
        box,
      },
      annotationOffer: null,
    });
  };

  return (
    <div
      ref={root}
      data-browser-pointing={point.tool}
      data-browser-places={places.length}
      data-browser-stepped={entry ? `${entry.role} ${entry.name}`.trim() : undefined}
      data-browser-element-lit={picking ? (elements.lit?.label ?? "") : undefined}
      // The held picture takes the arrow keys as its own, as the page does under the captain's control.
      role="application"
      aria-label={m.cardNotePointAt()}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
        // Esc ends Point at and leaves the view up.
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          point.end();
          requestAnimationFrame(() =>
            document.querySelector<HTMLButtonElement>("[data-browser-point-at]")?.focus(),
          );
          return;
        }
        if (writing || full) return;
        // Part of the page's arrows step through the page's elements from the one lit, and the
        // first lights the one under the pointer, or in the middle of the page; Enter picks it.
        // Shift still sizes a box of its own.
        if (picking && !event.shiftKey) {
          const step = STEPS[event.key];
          if (step) {
            event.preventDefault();
            event.stopPropagation();
            const from = elements.lit?.ref;
            elements.ask(
              from
                ? { from, step }
                : { at: pointer.current ?? { x: laidOut.width / 2, y: laidOut.height / 2 } },
            );
            return;
          }
          if (event.key === "Enter" && elements.lit) {
            event.preventDefault();
            event.stopPropagation();
            void pick(elements.lit.ref);
            return;
          }
        }
        const arrow = ARROWS[event.key];
        if (arrow) {
          event.preventDefault();
          event.stopPropagation();
          const [dx, dy] = arrow;
          // Shift sizes a box of its own, which the arrows then move as they do on a picture;
          // until then they step through what the page's outline names, in its order.
          if (keyBox || event.shiftKey || places.length === 0) {
            const step = keyStep(size);
            const from = keyBox ?? (entry ? boxOf(size, entry) : middleBox(size));
            if (point.tool !== "box") point.setTool("box");
            setKeyBox(
              event.shiftKey
                ? sizedBox(from, dx * step, dy * step)
                : keyBox
                  ? movedBox(from, dx * step, dy * step)
                  : from,
            );
            setStepped(null);
          } else {
            const forward = dx + dy > 0;
            setStepped((now) =>
              now === null
                ? forward
                  ? 0
                  : places.length - 1
                : (now + (forward ? 1 : -1) + places.length) % places.length,
            );
          }
          return;
        }
        if (event.key === "Enter" && layer.current) {
          const place = keyBox ?? (entry ? boxOf(size, entry) : undefined);
          if (!place) return;
          event.preventDefault();
          event.stopPropagation();
          void mark(
            place,
            placeClientBox(place, layer.current.getBoundingClientRect()),
            keyBox ? undefined : entry,
          );
        }
      }}
      style={{ position: "absolute", ...at, outline: "none" }}
    >
      <PictureMarks
        size={size}
        marks={marks}
        on={!writing && !full && !sending && !picking}
        tool={point.tool === "element" ? "box" : point.tool}
        next={next}
        onMark={(place, box) => void mark(place, box)}
        style={{ inset: 0 }}
        layerStyle={{ inset: 0 }}
        layerRef={layer}
      />
      {picking && (
        // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the picture's own arrows and Enter are the keyboard's way to every part.
        <div
          data-browser-element-surface=""
          onPointerMove={(event) => {
            if (writing || full || sending) return;
            const at = onPage(event.clientX, event.clientY);
            if (!at) return;
            pointer.current = at;
            elements.ask({ at });
          }}
          onClick={(event) => {
            const shownDocument = held.document;
            if (writing || full || sending || !shownDocument) return;
            const at = onPage(event.clientX, event.clientY);
            if (!at) return;
            pointer.current = at;
            const round = elements.round();
            void window.infinitary.browser
              .element(point.taskId, { at, document: shownDocument })
              .then((answer) => (answer.ok ? pick(answer.ref, round) : undefined))
              .catch(() => undefined);
          }}
          style={{ position: "absolute", inset: 0, cursor: "pointer" }}
        />
      )}
      {picking && !writing && elements.lit && (
        <ElementLabel place={elements.lit.place} label={elements.lit.label} />
      )}
    </div>
  );
}

/** The lit element's label, under its box, or over it where the box reaches the picture's foot. */
function ElementLabel({ place, label }: { place: NotePlace; label: string }) {
  const box = place.box;
  if (!box || !label) return null;
  const below = box.y + box.height < place.height * 0.9;
  return (
    <span
      data-browser-element-label=""
      className="inf-mono"
      style={{
        position: "absolute",
        left: `${(box.x / place.width) * 100}%`,
        top: `${((below ? box.y + box.height : box.y) / place.height) * 100}%`,
        transform: below ? "translateY(4px)" : "translateY(calc(-100% - 4px))",
        maxWidth: "60%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        padding: "1px 6px",
        borderRadius: 4,
        fontSize: 11,
        color: "var(--fg-1)",
        background: "var(--bg-1)",
        border: "1px solid var(--line-2)",
        pointerEvents: "none",
      }}
    >
      {label}
    </span>
  );
}
