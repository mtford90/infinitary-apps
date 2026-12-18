import type { BrowserImportSuggestion } from "@shared/browserImports";
import * as m from "@shared/i18n/messages.generated";
import {
  ALLOW_ONCE_LABEL,
  ASK_EACH_TIME_LABEL,
  ASK_FAILED_WORDS,
  askWords,
  attachmentStanding,
  blockedWords,
  browserDriverOf,
  CLOSE_PAGE_LABEL,
  canOpenAgain,
  googleRefusedWords,
  heldHttpOffer,
  NOT_NOW_LABEL,
  notSecureAddress,
  OPEN_AGAIN_LABEL,
  onTypedHttps,
  REPORT_PROBLEM_DRAFT,
  RETURN_CONTROL_LABEL,
  RETURN_CONTROL_NOTICE,
  SHOW_CHROME_WINDOW_LABEL,
  STALE_ATTACHMENT_WORDS,
  signInCaption,
  signInPlace,
  signInRuleLegend,
  stopViewWords,
  TAKE_CONTROL_LABEL,
  TASK_BROWSER_PAGE,
  TASK_BROWSER_PAGE_MAX,
  TASK_BROWSER_PAGE_MIN,
  type TaskBrowserAskAnswer,
  type TaskBrowserDriver,
  type TaskBrowserFact,
  type TaskBrowserFrame,
  toldWords,
  USE_PASSKEY_LABEL,
  USE_WITHOUT_ASKING_LABEL,
  unansweredWords,
  VIEW_DRIVER_WORDS,
} from "@shared/taskBrowser";
import { taskFactsOf } from "@shared/taskFacts";
import type { TaskDetail } from "@shared/tasks";
import type React from "react";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { launchedBrowserEnded, launchPendingDone } from "../app/browserLaunch";
import { useCommandKeys } from "../app/keyHints";
import { pressesSoFar } from "../app/presses";
import { openSavedSignIns } from "../app/shellCommands";
import { useShellStore } from "../app/store";
import { useModelNames } from "../app/useModelNames";
import { Button, IconButton, RowMenu, StatusDot } from "../design";
import { CardSizeContext } from "../design/cards/CardSize";
import { CARD_MAX_HEIGHT, cardFloor } from "../design/cards/ResponseCard";
import { useOverflowTitle } from "../design/core/overflowTitle";
import { useConnectionNoticeCovers } from "../devices/RemoteControl";
import {
  browserShownThereWords,
  browserWaitsForUpdate,
  changesOff,
  changesOffWords,
  firstMatePlace,
  isView,
} from "../devices/viewWords";
import { appReadExecutor } from "../plugins/reads/appExecutor";
import { BrowserColumnHead, FirstmateLane } from "./BrowserColumn";
import {
  type HeldFrame,
  PagePointAtButton,
  PagePointAtHint,
  PagePointAtLayer,
  usePagePointAt,
} from "./BrowserPointAt";
import { columnTargets, columnTo } from "./browserRequest";
import { CrewmateView } from "./CrewmateView";
import { firstmateQueue, pageQueue } from "./markedPictures";
import { RecordPaneChrome } from "./RecordPaneChrome";
import { recordPillToneOf } from "./recordFooter";
import { returnWordsOf } from "./returnWords";
import { useStageFocusable } from "./SurfaceReveal";
import { type AddressRefusal, TaskBrowserAddress } from "./TaskBrowserAddress";
import { TaskBrowserDialog } from "./TaskBrowserDialog";
import { TaskBrowserGive } from "./TaskBrowserGive";
import { TaskBrowserHttpOffer } from "./TaskBrowserHttpOffer";
import { TaskBrowserLaunchedSignIns } from "./TaskBrowserLaunchedSignIns";
import { TaskTabStrip } from "./TaskTabStrip";
import { pageSizes, useCaptainInput } from "./taskBrowserInput";
import { NO_TAB_FACTS, taskTabFactsOf } from "./taskTabs";
import { usePlacesHome } from "./useAnnotationHome";

/**
 * A task's own browser on the stage (docs/task-browser.md, "The view"; the
 * design skill's `components/cards/TaskBrowser`): the task card's own top -
 * the record's chrome with Hide in its corner, the title and the tabs - then
 * one row of browser chrome, the live page and a foot line, where the
 * captain watches the crewmate drive. A shell-held stack entry like the
 * record.
 *
 * The page is a picture: the host streams the hidden page's own pictures
 * while this view is up, and the view draws the newest on a canvas. The page
 * never enters the app's window, so More's menu may sit over it, and
 * nothing here reaches the page while the captain watches - watching is not
 * control. Take control makes it his (docs/task-browser.md, "Taking
 * control"): his pointer, wheel and keys on the picture go to the page as
 * they came, and nothing records them; Return control hands back directly,
 * with a visible sharing notice and a lasting site save choice (docs/task-browser.md,
 * "Signed-in sites").
 * The card's tab strip names each page Browser and its title; picking
 * another page is the captain's while he holds the browser, as navigation is.
 * Maximized, the view gives the page its room: the page lays out afresh at
 * that size, and goes back to its own once the view is restored.
 */

const CHROME_HEIGHT = 44;
const FOOT_HEIGHT = 36;
/** A single notice line, before its hairline. */
const NOTICE_HEIGHT = 32;
/** The return question's row: its line, then the rule for later tasks in the kept profile. */
const QUESTION_HEIGHT = 44 + 28;
/** The row of a page's ask: its line and its buttons (docs/task-browser.md, "A site's asks"). */
const ASK_HEIGHT = 44;
/**
 * The page's room: the card's cap less the surface's own border, the card's
 * top as it draws (`top`), the row above the page with its hairline, any
 * lines under it, and the foot line with its hairline.
 */
const pageMaxHeight = (notice: boolean, sharingHeight: number, top: number, line = 0) =>
  `calc(${CARD_MAX_HEIGHT} - ${2 + top + CHROME_HEIGHT + 1 + FOOT_HEIGHT + 1 + (notice ? NOTICE_HEIGHT + 1 : 0) + (sharingHeight ? sharingHeight + 1 : 0) + line}px)`;

/** The row's tint and dot for who holds the browser: his violet, attention's ember, or none. */
const ROW_TINT: Partial<Record<TaskBrowserDriver, string>> = {
  waiting: "var(--warn-dim)",
  captain: "var(--captain-dim)",
};
const DOT_TONE: Record<TaskBrowserDriver, "busy" | "idle" | "warn" | "captain"> = {
  crewmate: "busy",
  nobody: "idle",
  waiting: "warn",
  taking: "busy",
  captain: "captain",
};

/**
 * The page a request card's open-browser click handed the captain takes the
 * window's focus once it takes the captain's keys, so typing reaches it with
 * no click first (docs/task-browser.md, "Asking for help"). It waits while
 * control passes and the view comes forward, since an entry not yet shown
 * cannot take focus; a press begun since the click decides where focus goes
 * instead. Once, and only for the browser the click named.
 */
/**
 * The address field's suggestions from the captain's imported bookmarks and
 * history (docs/task-browser.md, "Imported bookmarks and history"): only in
 * this computer's own window, whose core answers them; a paired view or a
 * phone, which the core refuses, offers none.
 */
function importedSuggestions(
  thisMac: Parameters<typeof isView>[0],
): ((typed: string) => Promise<BrowserImportSuggestion[]>) | undefined {
  if (isView(thisMac)) return undefined;
  return window.infinitary.browser.imports?.suggest;
}

function useHandedOverFocus(
  taskId: string,
  fact: TaskBrowserFact | undefined,
  takesKeys: boolean,
  page: React.RefObject<HTMLDivElement | null>,
): void {
  const handed = useShellStore((s) => s.browserPageFocus);
  const focusable = useStageFocusable();
  const session = fact?.session;
  const generation = fact?.generation;
  const open = fact?.state === "open";
  useEffect(() => {
    if (!handed || handed.taskId !== taskId || generation === undefined) return;
    const same = session === handed.session && generation === handed.generation;
    const ready = takesKeys && focusable;
    if (same && open && !ready) return;
    useShellStore.setState({ browserPageFocus: null });
    if (same && ready && pressesSoFar() === handed.presses)
      page.current?.focus({ preventScroll: true });
  }, [handed, taskId, session, generation, open, takesKeys, focusable, page]);
}

/**
 * A card door in control (docs/task-browser.md, "From a card") takes the
 * page once its browser is open, as Take control does, then hands the page
 * the window's focus as a request card's click does. Once: the wish goes
 * with the attempt, with a browser the captain holds or is taking already,
 * and with one stopped for good.
 */
function useWantedControl(
  taskId: string,
  fact: TaskBrowserFact | undefined,
  driver: TaskBrowserDriver,
  refuse: (why: string | null) => void,
  failed: string,
): void {
  const wanted = useShellStore((s) => s.browserControlWanted[taskId]);
  const session = fact?.session;
  const generation = fact?.generation;
  const state = fact?.state;
  const own = fact?.state === "open" && fact.own === true;
  const reopens = fact !== undefined && canOpenAgain(fact);
  useEffect(() => {
    if (!wanted || state === undefined) return;
    const forget = () => useShellStore.getState().wantBrowserControl(taskId, null);
    // A stopped browser the press opens again comes back open; wait for it.
    if (state !== "open") {
      if (!reopens) forget();
      return;
    }
    if (session === undefined || generation === undefined) return;
    forget();
    if (own || driver === "captain" || driver === "taking") return;
    void window.infinitary.browser.take(taskId, { session, generation }).then(
      (result) => {
        if (!result.ok) refuse(result.text);
        else
          useShellStore.setState({
            browserPageFocus: { taskId, session, generation, presses: wanted.presses },
          });
      },
      () => refuse(failed),
    );
  }, [wanted, state, reopens, session, generation, own, driver, taskId, refuse, failed]);
}

const SURFACE: React.CSSProperties = {
  width: "100%",
  maxHeight: CARD_MAX_HEIGHT,
  minHeight: cardFloor(0),
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
  background: "var(--acrylic-bg)",
  backdropFilter: "var(--acrylic-blur)",
  WebkitBackdropFilter: "var(--acrylic-blur)",
  border: "1px solid var(--acrylic-border)",
  borderRadius: "var(--radius-l)",
  boxShadow: "var(--acrylic-shadow)",
};

const ROW: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "var(--space-1)",
  height: CHROME_HEIGHT,
  padding: "0 var(--space-2)",
  borderBottom: "1px solid var(--line-1)",
  flexShrink: 0,
  minWidth: 0,
};

const LINE: React.CSSProperties = {
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  minWidth: 0,
};

const LINK: React.CSSProperties = {
  padding: 0,
  border: 0,
  background: "none",
  font: "inherit",
  color: "var(--accent)",
  cursor: "pointer",
  whiteSpace: "nowrap",
  flexShrink: 0,
};

function icon(paths: string[]) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

const BACK = icon(["m15 18-6-6 6-6"]);
const FORWARD = icon(["m9 18 6-6-6-6"]);
const RELOAD = icon(["M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8", "M21 3v5h-5"]);

/**
 * How tall the card's top draws, followed as it changes: a long title wraps,
 * so the page's room is measured rather than counted. Answers the ref
 * callback the top takes.
 */
function useTopHeight(): [(node: HTMLDivElement | null) => void, number] {
  const [top, setTop] = useState<HTMLDivElement | null>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (!top) return;
    const measure = () => setHeight(top.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(top);
    return () => observer.disconnect();
  }, [top]);
  return [setTop, height];
}

function bitmapOf(
  frame: Pick<TaskBrowserFrame, "data">,
  type = "image/jpeg",
): Promise<ImageBitmap> {
  const raw = atob(frame.data);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return createImageBitmap(new Blob([bytes], { type }));
}

/**
 * Watches the task's page while the view is up and paints the newest
 * picture on the canvas the answered ref holds. A picture that arrives while
 * one decodes replaces the waiting one, so a busy page never queues; the
 * newest is kept for a canvas that mounts later (after Open again). Point at
 * holds the picture shown still (`hold`): newer ones wait, and the newest is
 * painted when it lets go. While it holds, the picture the host read the page's parts on
 * (the hold's `show`) takes the streamed one's place, so the captain points at what is picked
 * and sent.
 */
function useWatchedPage(taskId: string) {
  const scope = useRef<string | undefined>(undefined);
  const [paintedScope, setPaintedScope] = useState<string | undefined>(undefined);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const latest = useRef<TaskBrowserFrame | null>(null);
  const waiting = useRef<TaskBrowserFrame | null>(null);
  const offered = useRef<TaskBrowserFrame | null>(null);
  const shown = useRef<TaskBrowserFrame | null>(null);
  const held = useRef(false);
  const painting = useRef(false);
  const painted = useRef(0);
  const watchEpoch = useRef(0);
  const clearDisplayWatch = useRef<(() => void) | undefined>(undefined);

  const paint = useCallback(async () => {
    if (painting.current) return;
    painting.current = true;
    try {
      for (let next = waiting.current; next && !held.current; next = waiting.current) {
        waiting.current = null;
        const target = canvas.current;
        if (!target) break;
        const epoch = watchEpoch.current;
        try {
          const bitmap = await bitmapOf(next);
          if (
            canvas.current !== target ||
            watchEpoch.current !== epoch ||
            next.viewScope !== scope.current
          ) {
            bitmap.close();
            continue;
          }
          // Held while it decoded: it waits, unless a newer one already does.
          if (held.current) {
            bitmap.close();
            waiting.current ??= next;
            break;
          }
          shown.current = next;
          setPaintedScope(next.viewScope);
          if (target.width !== bitmap.width) target.width = bitmap.width;
          if (target.height !== bitmap.height) target.height = bitmap.height;
          target.getContext("2d")?.drawImage(bitmap, 0, 0);
          bitmap.close();
          const layout = { width: next.width, height: next.height };
          const previous = pageSizes.get(target);
          if (previous?.width !== layout.width || previous.height !== layout.height) {
            pageSizes.set(target, layout);
            target.style.setProperty("--browser-page-width", `${layout.width}px`);
            target.style.setProperty("--browser-page-aspect", String(layout.width / layout.height));
          }
          painted.current += 1;
          // Typed hooks a check reads: how many pictures, at what size.
          target.dataset.browserFrames = String(painted.current);
          target.dataset.browserFrameSize = `${next.width}x${next.height}`;
        } catch {
          // A picture that does not decode is skipped; the next one follows.
        }
      }
    } finally {
      painting.current = false;
    }
  }, []);

  useEffect(() => {
    const off = window.infinitary.browser.onFrame((frame) => {
      if (frame.taskId !== taskId) return;
      if (frame.viewScope !== scope.current) {
        offered.current = frame;
        return;
      }
      latest.current = frame;
      waiting.current = frame;
      void paint();
    });
    void window.infinitary.browser.watch(taskId).catch(() => undefined);
    return () => {
      off();
      watchEpoch.current++;
      latest.current = null;
      offered.current = null;
      waiting.current = null;
      shown.current = null;
      void window.infinitary.browser.unwatch(taskId).catch(() => undefined);
    };
  }, [taskId, paint]);

  const holds = useRef(0);
  const setScope = useCallback(
    (next: string | undefined) => {
      if (scope.current === next) return;
      scope.current = next;
      watchEpoch.current++;
      holds.current++;
      if (!held.current) {
        shown.current = null;
        const node = canvas.current;
        node?.getContext("2d")?.clearRect(0, 0, node.width, node.height);
      }
      latest.current = offered.current?.viewScope === next ? offered.current : null;
      offered.current = null;
      waiting.current = latest.current;
      void paint();
    },
    [paint],
  );

  const mount = useCallback(
    (node: HTMLCanvasElement | null) => {
      clearDisplayWatch.current?.();
      canvas.current = node;
      painted.current = 0;
      if (!node) return;
      let sent = "";
      const display = () => {
        const bounds = node.getBoundingClientRect();
        if (!(bounds.width > 0 && bounds.height > 0)) return;
        const width = Math.min(
          2 * TASK_BROWSER_PAGE_MAX.width,
          Math.ceil(bounds.width * devicePixelRatio),
        );
        const height = Math.min(
          2 * TASK_BROWSER_PAGE_MAX.height,
          Math.ceil(bounds.height * devicePixelRatio),
        );
        const key = `${width}x${height}`;
        if (key === sent) return;
        sent = key;
        void window.infinitary.browser.watch(taskId, { width, height }).catch(() => undefined);
      };
      const observer = new ResizeObserver(display);
      observer.observe(node);
      window.addEventListener("resize", display);
      clearDisplayWatch.current = () => {
        observer.disconnect();
        window.removeEventListener("resize", display);
      };
      if (latest.current && latest.current.viewScope === scope.current) {
        waiting.current = latest.current;
        void paint();
      }
    },
    [paint, taskId],
  );
  const show = useCallback(async (png: string, hold: number): Promise<boolean> => {
    const target = canvas.current;
    const current = () => held.current && holds.current === hold && canvas.current === target;
    if (!target || !current()) return false;
    try {
      const bitmap = await bitmapOf({ data: png }, "image/png");
      try {
        const context = target.getContext("2d");
        if (!current() || !context) return false;
        // Drawn over the canvas as it is, so the view keeps its size and the pointer its scale.
        context.drawImage(bitmap, 0, 0, target.width, target.height);
        target.dataset.browserHeld = "read";
        return true;
      } finally {
        bitmap.close();
      }
    } catch {
      return false;
    }
  }, []);
  const hold = useCallback(
    (on: boolean): HeldFrame | null => {
      const wasHeld = held.current;
      held.current = on;
      holds.current += 1;
      const hold = holds.current;
      if (!on) {
        const node = canvas.current;
        if (node) {
          delete node.dataset.browserHeld;
          if (shown.current?.viewScope !== scope.current) {
            shown.current = null;
            node.getContext("2d")?.clearRect(0, 0, node.width, node.height);
          }
        }
        if (wasHeld) waiting.current ??= latest.current;
        void paint();
        return null;
      }
      const frame = shown.current;
      return frame
        ? {
            frame,
            current: () => held.current && holds.current === hold,
            show: (png) => show(png, hold),
          }
        : null;
    },
    [paint, show],
  );
  return useMemo(
    () => ({ canvas: mount, hold, setScope, paintedScope }),
    [mount, hold, setScope, paintedScope],
  );
}

/** How long the view's room holds still before the page lays out at it again. */
const ROOM_SETTLE_MS = 120;

const within = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.floor(value)));

/**
 * While the view is maximized, or always for a browser the captain opened,
 * the page takes the room the view gives it (docs/task-browser.md, "The
 * view"): the page's own place under the row, the browser's lines and above
 * the foot line. The persistent sharing notice belongs to that chrome;
 * transient refusal lines keep the page's size under them.
 * Restored or gone, the view gives the page back its own size. Answers the
 * ref the view's surface takes.
 */
function usePageRoom(
  taskId: string,
  takesRoom: boolean,
  open: boolean,
): React.RefObject<HTMLElement | null> {
  const surface = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!takesRoom) return;
    return () => {
      void window.infinitary.browser.size(taskId, null).catch(() => undefined);
    };
  }, [taskId, takesRoom]);

  useEffect(() => {
    const node = surface.current;
    const page = node?.querySelector<HTMLElement>("[data-browser-page]");
    if (!takesRoom || !open || !node || !page) return;
    let asked = "";
    let timer = 0;
    const measure = () => {
      let height = page.clientHeight;
      for (const passing of node.querySelectorAll<HTMLElement>("[data-browser-passing]")) {
        height += passing.offsetHeight;
      }
      const size = {
        width: within(page.clientWidth, TASK_BROWSER_PAGE_MIN.width, TASK_BROWSER_PAGE_MAX.width),
        height: within(height, TASK_BROWSER_PAGE_MIN.height, TASK_BROWSER_PAGE_MAX.height),
      };
      const key = `${size.width}x${size.height}`;
      if (key === asked) return;
      asked = key;
      void window.infinitary.browser.size(taskId, size).catch(() => undefined);
    };
    // A window being resized settles before the page lays out again.
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, ROOM_SETTLE_MS);
    });
    observer.observe(node);
    observer.observe(page);
    measure();
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [taskId, takesRoom, open]);

  return surface;
}

export function TaskBrowserView({
  taskId,
  from,
  onDrawn,
  request,
  crew,
}: {
  taskId: string;
  /**
   * The card that opened the view (docs/task-card-tabs.md, "From a card"),
   * and, from a card's live attachment, the browser it named
   * (docs/task-browser.md, "From a card"): a line under the row says when
   * that browser is no longer the task's.
   */
  from?: { cardId: string; session?: string; generation?: number };
  onDrawn: () => void;
  /**
   * The column's place beside the page, whichever lane its To shows
   * (docs/task-browser.md, "To"): open at the thread column's width, or
   * folded to its latest line under the page, and its fold.
   */
  crew?:
    | { open: boolean; width: number; onToggle: (open: boolean, byKey: boolean) => void }
    | undefined;
  /**
   * The card docked beside the page, while it is still up
   * (docs/task-browser.md, "The request beside the page" and "A card beside
   * the page"). A request (`handoff`, with the browser it asked about) is
   * drawn as a column beside that page while the captain holds it, and the
   * words left in its field ride Return control; any other card is drawn
   * beside whatever page the task's browser shows.
   */
  request?:
    | {
        cardId: string;
        /** A request's own browser: it docks only beside that page, while it is the captain's. */
        handoff?: { session: string; generation: number };
        /** Open beside the page, else folded to `line` under it (the stage's `requestPlacement`). */
        open: boolean;
        /** The open column's width, the thread column's own. */
        width: number;
        onOpen?: () => void;
        column: React.ReactNode;
        line: React.ReactNode;
      }
    | undefined;
}) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  /** How many times the record's read failed since it last answered. */
  const [failures, setFailures] = useState(0);
  const [fit, setFit] = useState(true);
  /** Why Open again could not open one now; cleared by the next try. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [saveWarning, setSaveWarning] = useState<string | null>(null);
  /** The rule the captain picked for the shown site, by the site it was picked for. */
  const [ruleFor, setRuleFor] = useState<{ key: string; automatic: boolean } | null>(null);
  /** Why the address the captain typed did not open, for the line under the row. */
  const [addressRefusal, setAddressRefusal] = useState<AddressRefusal | null>(null);
  /** The captain's Take control or Return control is on its way. */
  const [moving, setMoving] = useState<"take" | "return" | null>(null);
  /** The captain's answer to the page's ask is on its way. */
  const [answering, setAnswering] = useState<TaskBrowserAskAnswer | null>(null);
  /** The captain's Use my sign-in or Keep my sign-in is on its way, on a browser they opened. */
  const [signingIn, setSigningIn] = useState<"use" | "keep" | null>(null);
  // Give to crewmate's panel, open under the private line (docs/task-browser.md, "Giving a page to a crewmate").
  const [giving, setGiving] = useState(false);
  // Give, Escape or Cancel in the give panel puts focus back on the button that opened it.
  const giveOpen = useRef<HTMLButtonElement>(null);
  const [refocusGive, setRefocusGive] = useState(false);
  useEffect(() => {
    if (!refocusGive || giving) return;
    giveOpen.current?.focus();
    setRefocusGive(false);
  }, [refocusGive, giving]);
  const watch = useWatchedPage(taskId);
  // Point at holds the page's picture still and marks a place on it
  // (docs/task-browser.md, "Pointing at a page").
  const point = usePagePointAt(taskId, watch);
  const [canvasNode, setCanvasNode] = useState<HTMLCanvasElement | null>(null);
  const canvas = useCallback(
    (node: HTMLCanvasElement | null) => {
      watch.canvas(node);
      setCanvasNode(node);
    },
    [watch],
  );
  const placesHome = usePlacesHome();
  const maximized = useContext(CardSizeContext)?.maximized ?? false;
  const modelName = useModelNames();
  const [topRef, topHeight] = useTopHeight();
  const [lineRef, lineHeight] = useTopHeight();
  const controlKeys = useCommandKeys("browser.control");
  // Any window shows the page, wherever the first mate lives, unless the
  // first mate there is too old to send it (docs/view.md).
  const thisMac = useShellStore((s) => s.thisMac);
  const there = browserWaitsForUpdate(thisMac) ? browserShownThereWords(thisMac) : null;
  // The words name the computer the first mate lives on, as every other
  // sentence on a computer that controls it does (docs/view.md).
  const place = firstMatePlace(thisMac);
  // Every control here changes the browser on the first mate's computer:
  // while changes are off they are marked off with the reason, as every
  // other card button there is.
  const offWords = changesOff(thisMac) && isView(thisMac) ? changesOffWords(thisMac) : null;
  const noticeCovers = useConnectionNoticeCovers(offWords);
  const offNote = noticeCovers ? undefined : (offWords ?? undefined);

  useEffect(() => {
    setDetail(null);
    setFailures(0);
    return appReadExecutor().subscribe(
      "tasks.detail",
      { id: taskId },
      {
        onValue: (value) => {
          setDetail(value as TaskDetail);
          setFailures(0);
        },
        onError: () => setFailures((n) => n + 1),
      },
    );
  }, [taskId]);

  // Drawn when shown, never prepared: the stage may bring it in at once.
  useEffect(() => {
    onDrawn();
  }, [onDrawn]);

  // A browser the captain opened is read by this window alone, never in the
  // task's detail (docs/task-browser.md, "A browser you open").
  const launched = useShellStore((s) =>
    s.launchedBrowser?.taskId === taskId ? s.launchedBrowser : null,
  );
  const returnToRecord = useShellStore((s) => s.openRecord);
  const browserDisabled = useShellStore((s) => s.browserDisabled) || detail?.browserDisabled;
  // One the captain opened ends with the policy, and its view goes with it.
  const launchedHere = launched !== null;
  useEffect(() => {
    if (browserDisabled && !launchedHere) returnToRecord(taskId, from);
  }, [browserDisabled, launchedHere, returnToRecord, taskId, from]);
  const fact = launched ? launched.fact : detail?.browser;
  const viewScope = fact?.state === "open" ? fact.viewScope : undefined;
  const setScope = watch.setScope;
  useLayoutEffect(() => setScope(viewScope), [setScope, viewScope]);
  const pendingDone = useCallback(() => launchPendingDone(taskId), [taskId]);
  // No crewmate reads a browser the captain opened at the check's own size,
  // so its page always lays out at the room its view gives it.
  const room = usePageRoom(taskId, maximized || launchedHere, fact?.state === "open");
  const driver: TaskBrowserDriver = detail ? browserDriverOf(detail, fact) : "nobody";
  const who = VIEW_DRIVER_WORDS[driver];
  const captain = fact?.state === "open" && driver === "captain";
  // With Point at on the pointer and the keys mark, and none reaches the page.
  const takesKeys =
    captain &&
    offWords === null &&
    !point.on &&
    moving === null &&
    (viewScope === undefined || viewScope === watch.paintedScope);
  const pageKey =
    fact?.state === "open"
      ? JSON.stringify([fact.session, fact.generation, fact.page ?? 1, fact.url, captain])
      : "";
  const input = useCaptainInput(taskId, takesKeys, pageKey, viewScope, point.on);
  useHandedOverFocus(taskId, fact, takesKeys, input.ref);
  useWantedControl(
    taskId,
    fact,
    driver,
    setRefusal,
    m.cardBrowserHandFailed({ place: place.This }),
  );
  // A refusal belongs to the state it answered.
  const factState = fact?.state;
  useEffect(() => {
    if (factState !== undefined) setRefusal(null);
  }, [factState]);
  // A refused move belongs to the page it was refused on.
  const factUrl = fact?.state === "open" ? fact.url : undefined;
  useEffect(() => {
    if (factUrl !== undefined) setRefusal(null);
    setAddressRefusal((now) =>
      now?.typed !== undefined && factUrl !== undefined && onTypedHttps(now.typed, factUrl)
        ? now
        : null,
    );
  }, [factUrl]);
  // An address refusal is the captain's own while they hold the page.
  useEffect(() => {
    if (!captain) setAddressRefusal(null);
  }, [captain]);
  const currentSite = fact?.state === "open" ? fact.site : undefined;
  const kept = fact?.state === "open" && fact.kept === true;
  const currentKey = `${fact?.session}:${fact?.generation}:${currentSite}`;
  // The site's rule on the computer the browser runs on, which its fact
  // carries: a listed site keeps its rule, and a new one starts at Use it
  // without asking, the captain's chosen default (docs/task-browser.md, "Signed-in sites").
  const listed = fact?.state === "open" ? fact.rule : undefined;
  const automatic = ruleFor?.key === currentKey ? ruleFor.automatic : listed !== "ask";
  // The record keeps the card the view came from, so Hide on it returns there too.
  const openRecord = () =>
    useShellStore.getState().openRecord(taskId, from ? { cardId: from.cardId } : undefined);
  // A card's browser that is no longer the task's is said so, above
  // whatever the task's browser is now.
  const standing =
    from?.session !== undefined && from.generation !== undefined && detail
      ? attachmentStanding({ session: from.session, generation: from.generation }, fact)
      : "same";
  // Nothing answers at its page: said in the same line, ahead of a stale card's words.
  const unanswered =
    fact?.state === "open" && fact.unanswered
      ? unansweredWords(fact.site, driver, fact.starting)
      : undefined;
  // A page on an address the browser refuses shows the engine's own error:
  // the same line says what Infinitary blocked and why.
  const blocked =
    fact?.state === "open" && fact.policyBlocked
      ? m.cardBrowserBlockedPolicy({ site: fact.site })
      : fact?.state === "open" && fact.blocked
        ? blockedWords(fact.site, fact.blocked, driver)
        : undefined;
  // Google's own refusal of a sign-in in the built-in engine: the line says why and what helps.
  const googleRefused =
    fact?.state === "open" && fact.googleRefused ? googleRefusedWords(driver) : undefined;
  const noticeWords =
    addressRefusal?.text ??
    unanswered ??
    blocked ??
    googleRefused ??
    (standing === "same" ? undefined : STALE_ATTACHMENT_WORDS[standing]);
  const inputWarning = input.overloaded ? m.cardBrowserInputOverloaded() : undefined;
  // A request docks beside the page it asked about, never beside another,
  // and only while that page is the captain's; any other card docks beside
  // the page the task's browser shows, whoever drives it.
  const handoff = request?.handoff;
  const docked =
    request &&
    fact?.state === "open" &&
    (!handoff ||
      (standing === "same" &&
        (driver === "captain" || driver === "taking") &&
        attachmentStanding(handoff, fact) === "same"))
      ? request
      : undefined;
  // The column's To (docs/task-browser.md, "To"): the docked card's thread,
  // the crewmate or the first mate, and beside the captain's own page only
  // the card that opened it.
  const picked = useShellStore((s) => s.browserColumnTo[taskId]);
  const targets =
    fact?.state === "open" ? columnTargets(docked !== undefined, fact.own === true) : [];
  const to = columnTo(targets, picked, docked?.cardId);
  const column =
    to === undefined
      ? undefined
      : (crew ??
        (docked && {
          open: docked.open,
          width: docked.width,
          onToggle: (open: boolean) => {
            if (open) docked.onOpen?.();
          },
        }));
  const folded = column !== undefined && !column.open;
  // A note on the page leaves with the words of the lane beside it: Point at
  // is offered where one is there to take it.
  const pointOffered = placesHome && fact?.state === "open" && column !== undefined;
  const noteOwner =
    to === "card" && docked
      ? docked.cardId
      : to === "firstmate"
        ? firstmateQueue(taskId)
        : pageQueue(taskId);
  const endPoint = point.end;
  useEffect(() => {
    if (!pointOffered) endPoint();
  }, [pointOffered, endPoint]);
  const noticeFit = useOverflowTitle(noticeWords);
  // Open over http (docs/task-browser.md, "Open over http"): for a typed
  // address whose https did not answer, or the plain-http address the page
  // the captain holds rests on.
  const httpUrl = !captain
    ? undefined
    : addressRefusal
      ? addressRefusal.http
      : unanswered === undefined
        ? heldHttpOffer(fact)
        : undefined;

  const notice =
    noticeWords === undefined ? null : (
      <div
        data-browser-notice={
          addressRefusal
            ? "address"
            : unanswered
              ? "unanswered"
              : blocked
                ? "blocked"
                : googleRefused
                  ? "google-refused"
                  : standing
        }
        ref={httpUrl === undefined ? noticeFit.ref : undefined}
        title={httpUrl === undefined ? noticeFit.title : undefined}
        style={{
          ...LINE,
          height: NOTICE_HEIGHT,
          lineHeight: `${NOTICE_HEIGHT}px`,
          padding: "0 var(--space-3)",
          borderBottom: "1px solid var(--line-1)",
          fontSize: "var(--text-sm)",
          color: "var(--fg-2)",
          flexShrink: 0,
          ...(httpUrl === undefined
            ? {}
            : { display: "flex", alignItems: "center", gap: "var(--space-2)" }),
        }}
      >
        {httpUrl === undefined ? (
          noticeWords
        ) : (
          <>
            <span ref={noticeFit.ref} title={noticeFit.title} style={{ ...LINE, flex: "1 1 auto" }}>
              {noticeWords}
            </span>
            <TaskBrowserHttpOffer
              taskId={taskId}
              viewScope={viewScope}
              url={httpUrl}
              off={offWords ?? undefined}
              onRefusal={(text) => setAddressRefusal({ text })}
            />
          </>
        )}
      </div>
    );
  const facts = detail ? taskFactsOf(detail, modelName) : null;
  // The record's own top, as the Info and Crewmate tabs draw it, so Hide and
  // the size control stay in the card's corner whichever tab is shown. The
  // card's tab strip names each page Browser and its title; picking another
  // page is the controller's, as navigation is.
  const top = (
    <div
      ref={topRef}
      style={{ display: "flex", flexDirection: "column", flexShrink: 0, minWidth: 0 }}
    >
      <RecordPaneChrome
        reading={facts?.status ?? null}
        pillTone={detail ? recordPillToneOf(detail) : "neutral"}
        failures={failures}
        taskKey={detail?.key ?? null}
        title={facts?.title ?? ""}
        tabs={
          <TaskTabStrip
            taskId={taskId}
            shown="browser"
            browser={fact}
            facts={detail ? taskTabFactsOf(detail) : NO_TAB_FACTS}
            captain={captain}
            pagesOff={offWords}
          />
        }
      />
    </div>
  );

  // A browser the captain opened shows once its first read answers; one
  // that has ended closes its view (../app/browserLaunch).
  if (launched && there === null && fact?.state !== "open") {
    return (
      <section
        ref={room}
        data-task-browser={taskId}
        data-browser-state="opening"
        aria-label={m.cardBrowserSurface()}
        style={SURFACE}
      >
        {top}
      </section>
    );
  }

  if (there !== null || !fact || fact.state === "stopped") {
    const stopped = fact?.state === "stopped" ? fact : null;
    const words = there ?? (stopped ? stopViewWords(stopped) : null);
    const again = there === null && stopped !== null && canOpenAgain(stopped);
    const openAgain = async () => {
      setOpening(true);
      setRefusal(null);
      try {
        const result = await window.infinitary.browser.reopen(taskId);
        if (!result.ok) setRefusal(result.text);
      } catch {
        setRefusal(m.cardBrowserOpenFailed({ place: place.This }));
      } finally {
        setOpening(false);
      }
    };
    return (
      <section
        ref={room}
        data-task-browser={taskId}
        data-browser-state={
          there !== null ? "there" : refusal ? "unavailable" : stopped ? "stopped" : "none"
        }
        aria-label={m.cardBrowserSurface()}
        style={SURFACE}
      >
        {top}
        {notice}
        <div
          data-browser-stopped={stopped?.stopped ?? ""}
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "var(--space-2)",
            minHeight: 320,
            padding: "var(--space-6)",
            textAlign: "center",
          }}
        >
          <div style={{ color: "var(--fg-1)", fontSize: "var(--text-base)", fontWeight: 500 }}>
            {refusal ??
              words?.lead ??
              (detail || failures > 0 ? m.cardBrowserNone({ place: place.this }) : "")}
          </div>
          {words && !refusal && (
            <div style={{ color: "var(--fg-2)", fontSize: "var(--text-sm)" }}>{words.detail}</div>
          )}
          {again && (
            <>
              <span data-browser-open-again="" style={{ marginTop: "var(--space-2)" }}>
                <Button
                  variant="secondary"
                  size="sm"
                  pending={opening}
                  off={offWords !== null}
                  note={offNote}
                  aria-description={offWords ?? undefined}
                  onClick={() => void openAgain()}
                >
                  {OPEN_AGAIN_LABEL}
                </Button>
              </span>
              <div style={{ color: "var(--fg-3)", fontSize: "var(--text-xs)" }}>
                {m.cardBrowserOpenAgainCaption()}
              </div>
            </>
          )}
        </div>
      </section>
    );
  }

  // What the crewmate did last while it drives, or why it asked for him.
  const did =
    driver === "crewmate" ? fact.did : driver === "waiting" ? fact.request?.reason : undefined;
  const handle =
    fact.session !== undefined && fact.generation !== undefined
      ? { session: fact.session, generation: fact.generation }
      : null;
  const stop = async () => {
    const result = await window.infinitary.browser.stop(taskId).catch(() => null);
    if (result && !result.ok) setRefusal(result.text);
  };
  // Close on a browser the captain opened ends it and its task: its view goes
  // at once, and nothing of the page stays but a site they chose to keep.
  const closeLaunched = async () => {
    setMoving("return");
    setRefusal(null);
    try {
      const result = await window.infinitary.browser.stop(taskId);
      if (!result.ok) setRefusal(result.text);
      else launchedBrowserEnded(taskId);
    } catch {
      setRefusal(m.cardBrowserHandFailed({ place: place.This }));
    } finally {
      setMoving(null);
    }
  };
  const signIn = async (choice: "use" | "keep") => {
    if (!handle || fact.state !== "open") return;
    // The choice names the page and sign-in this view shows, so one that
    // changed before it arrives is refused, never applied to another site.
    const offer = fact.offer;
    const shown =
      choice === "use"
        ? offer && { choice, page: fact.site, site: offer.site, savedAt: offer.savedAt }
        : { choice, page: fact.site };
    if (!shown) return;
    setSigningIn(choice);
    setRefusal(null);
    try {
      const result = await window.infinitary.browser.launchedSignIn(taskId, handle, shown);
      if (!result.ok) setRefusal(result.text);
    } catch {
      setRefusal(m.cardBrowserHandFailed({ place: place.This }));
    } finally {
      setSigningIn(null);
    }
  };
  const handOver = async (which: "take" | "return") => {
    if (!handle) return;
    setMoving(which);
    setRefusal(null);
    setSaveWarning(null);
    try {
      // Words left in the docked request's field go with the return, once.
      let words = "";
      if (which === "return" && docked?.handoff) {
        const ready = await returnWordsOf(docked.cardId);
        if ("refusal" in ready) {
          setRefusal(ready.refusal);
          return;
        }
        if ("held" in ready) return;
        words = ready.words;
      }
      const result =
        which === "return"
          ? await window.infinitary.browser.return(taskId, handle, {
              ...(kept ? { site: fact.keepAs ?? fact.site, automatic } : {}),
              ...(words ? { words } : {}),
            })
          : await window.infinitary.browser.take(taskId, handle);
      if (!result.ok) setRefusal(result.text);
      else {
        if (which === "return" && words && docked?.handoff)
          useShellStore.getState().setReplyDraft(docked.cardId, "");
        if (result.warning) setSaveWarning(result.warning);
      }
    } catch {
      setRefusal(m.cardBrowserHandFailed({ place: place.This }));
    } finally {
      setMoving(null);
    }
  };
  const copyAddress = () => void navigator.clipboard.writeText(fact.url).catch(() => undefined);
  const navigation = (label: string, go: "back" | "forward" | "reload", glyph: React.ReactNode) =>
    // Navigation belongs to whoever has control; watching is not control.
    captain && offWords !== null ? (
      // Its label says why, as a watcher's says who drives.
      <IconButton label={`${label} · ${offWords}`} off style={{ flexShrink: 0 }}>
        {glyph}
      </IconButton>
    ) : captain ? (
      <IconButton
        label={label}
        onClick={() => {
          setRefusal(null);
          // A move the browser refused - one that would send a form again - says why.
          void window.infinitary.browser
            .input(taskId, { kind: "go", go, viewScope })
            .then((result) => {
              if (!result.ok) setRefusal(result.text);
            })
            .catch(() => undefined);
        }}
        style={{ flexShrink: 0 }}
      >
        {glyph}
      </IconButton>
    ) : (
      // Marked off, so the keyboard reaches who has control as the pointer does.
      <IconButton label={`${label} · ${who}`} off style={{ flexShrink: 0 }}>
        {glyph}
      </IconButton>
    );
  // The dot and the button's words say who holds the page; its name and
  // label on rest say it in words too.
  const holder = who.charAt(0).toLocaleUpperCase() + who.slice(1);
  const dot = (
    <span aria-hidden="true" style={{ display: "inline-flex", marginInlineEnd: "var(--space-2)" }}>
      <StatusDot tone={DOT_TONE[driver]} label={holder} nativeTitle={false} />
    </span>
  );
  const controlButton = (
    label: string,
    onClick: () => void,
    emphasis: "primary" | "secondary",
    keys: boolean,
    rest: string = holder,
  ) => (
    <Button
      variant={emphasis}
      size="sm"
      icon={dot}
      pending={moving !== null}
      off={offWords !== null}
      // Marked off, the reason is its description; on rest it is hidden while the connection notice says it.
      note={offWords !== null ? offNote : rest}
      aria-description={offWords ?? undefined}
      aria-label={m.cardBrowserControlName({ holder, action: label })}
      onClick={onClick}
      {...(keys ? controlKeys : {})}
      style={{ flexShrink: 0, alignItems: "center" }}
    >
      {label}
    </Button>
  );
  const control =
    driver === "captain" ? (
      // A browser the captain opened ends with its task; one his click on a
      // page opened has no crewmate to hand to, so it closes too.
      launched ? (
        controlButton(
          m.cardBrowserLaunchClose(),
          () => void closeLaunched(),
          "primary",
          false,
          m.cardBrowserLaunchCloseHint(),
        )
      ) : fact.own ? (
        controlButton(CLOSE_PAGE_LABEL, () => void handOver("return"), "primary", false)
      ) : (
        controlButton(RETURN_CONTROL_LABEL, () => void handOver("return"), "primary", true)
      )
    ) : driver === "taking" ? (
      // The crewmate's current action finishes first: the place shows that, with no button.
      <span
        data-browser-taking=""
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "var(--space-2)",
          paddingInlineStart: "var(--space-2)",
          color: "var(--fg-2)",
          whiteSpace: "nowrap",
          flexShrink: 0,
        }}
      >
        <StatusDot tone={DOT_TONE.taking} label={who} />
        {who}
      </span>
    ) : (
      controlButton(
        TAKE_CONTROL_LABEL,
        () => void handOver("take"),
        driver === "waiting" ? "primary" : "secondary",
        true,
      )
    );
  const question = captain && !fact.own;
  const sharingHeight = launched
    ? CHROME_HEIGHT
    : !question
      ? 0
      : kept
        ? QUESTION_HEIGHT
        : CHROME_HEIGHT;
  // A browser the captain opened starts on a blank page, whose address field is empty.
  const blankPage = launched !== null && fact.url === "about:blank";
  // What the page asks the captain now, and a passkey or another app it told no to while its site shows.
  const ask = captain ? fact.ask : undefined;
  // A dialog the page waits on the captain to answer (docs/task-browser.md, "A page's dialog").
  const dialog = captain ? fact.dialog : undefined;
  const told = captain && !ask && fact.told?.site === fact.site ? fact.told : undefined;
  const toldApp =
    captain && !ask && !told && fact.toldApp?.site === fact.site ? fact.toldApp : undefined;
  const toldLine = told
    ? toldWords(told)
    : toldApp
      ? m.cardBrowserToldApp({ site: toldApp.site })
      : undefined;
  const answerAsk = async (answer: TaskBrowserAskAnswer) => {
    if (!handle || !ask) return;
    setAnswering(answer);
    setRefusal(null);
    try {
      const result = await window.infinitary.browser.ask(taskId, handle, ask.id, answer);
      if (!result.ok) setRefusal(result.text);
    } catch {
      setRefusal(ASK_FAILED_WORDS);
    } finally {
      setAnswering(null);
    }
  };
  const asksHeight = (ask ? ASK_HEIGHT + 1 : 0) + (toldLine ? NOTICE_HEIGHT + 1 : 0);
  // Use passkey answers "show", which a computer without the ask-first change also takes.
  const askButtons =
    ask?.kind === "passkey"
      ? ask.allowed
        ? ([["show", SHOW_CHROME_WINDOW_LABEL, "primary"]] as const)
        : ([
            ["show", USE_PASSKEY_LABEL, "primary"],
            ["not-now", NOT_NOW_LABEL, "secondary"],
          ] as const)
      : ([
          ["allow", ALLOW_ONCE_LABEL, "primary"],
          ["not-now", NOT_NOW_LABEL, "secondary"],
        ] as const);
  const asks = (
    <>
      {ask && (
        <fieldset
          aria-label={askWords(ask)}
          data-browser-ask={ask.kind}
          style={{
            margin: 0,
            display: "flex",
            alignItems: "center",
            gap: "var(--space-2)",
            height: ASK_HEIGHT,
            padding: "0 var(--space-3)",
            // A fieldset draws a border all round: only the hairline under it stays.
            borderWidth: "0 0 1px",
            borderStyle: "solid",
            borderColor: "var(--line-1)",
            background: "var(--warn-dim)",
            fontSize: "var(--text-sm)",
            color: "var(--fg-1)",
            flexShrink: 0,
            minWidth: 0,
          }}
        >
          <span title={askWords(ask)} style={{ ...LINE, flex: 1 }}>
            {askWords(ask)}
          </span>
          {askButtons.map(([answer, label, variant]) => (
            <Button
              key={answer}
              variant={variant}
              size="sm"
              pending={answering === answer}
              off={offWords !== null}
              note={offNote}
              aria-description={offWords ?? undefined}
              data-browser-ask-answer={answer}
              onClick={() => void answerAsk(answer)}
              style={{ flexShrink: 0 }}
            >
              {label}
            </Button>
          ))}
        </fieldset>
      )}
      {toldLine && (
        <div
          role="status"
          data-browser-told={told ? told.where : "app"}
          title={toldLine}
          style={{
            ...LINE,
            height: NOTICE_HEIGHT,
            lineHeight: `${NOTICE_HEIGHT}px`,
            padding: "0 var(--space-3)",
            borderBottom: "1px solid var(--line-1)",
            fontSize: "var(--text-sm)",
            color: "var(--fg-2)",
            flexShrink: 0,
          }}
        >
          {toldLine}
        </div>
      )}
    </>
  );

  return (
    <section
      ref={room}
      data-task-browser={taskId}
      data-browser-state={driver === "crewmate" ? "watching" : driver}
      // The column's To targets, read by its commands while it is folded too.
      data-browser-targets={targets.join(" ") || undefined}
      aria-label={m.cardBrowserSurface()}
      style={SURFACE}
    >
      {top}
      <div style={{ display: "flex", flex: "1 1 auto", minHeight: 0, minWidth: 0 }}>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            flex: "1 1 auto",
            minHeight: 0,
            minWidth: 0,
          }}
        >
          <div
            data-browser-chrome=""
            data-browser-control={driver}
            style={{ ...ROW, ...(ROW_TINT[driver] ? { background: ROW_TINT[driver] } : {}) }}
          >
            {navigation(m.cardBrowserBack(), "back", BACK)}
            {navigation(m.cardBrowserForward(), "forward", FORWARD)}
            {navigation(m.cardBrowserReload(), "reload", RELOAD)}
            <div
              data-browser-status=""
              data-browser-driver={driver}
              style={{
                flex: 1,
                minWidth: 0,
                alignSelf: "stretch",
                margin: "var(--space-1) 0",
                display: "flex",
                alignItems: "center",
                gap: "var(--space-2)",
                padding: "0 var(--space-2) 0 var(--space-1)",
                border: "1px solid var(--line-1)",
                borderRadius: "var(--radius-m)",
                background: "var(--bg-1)",
                fontSize: "var(--text-sm)",
              }}
            >
              {/* The control button at the field's start says who holds the page and hands it over. */}
              <span
                data-browser-control-button=""
                data-browser-handoff={fact.own ? undefined : ""}
                style={{ display: "contents" }}
              >
                {control}
              </span>
              <TaskBrowserAddress
                taskId={taskId}
                viewScope={viewScope}
                url={blankPage ? "" : fact.url}
                site={blankPage ? "" : fact.site}
                notSecure={fact.blocked === undefined && notSecureAddress(fact.url)}
                did={did}
                typable={captain && offWords === null}
                readOnlyWhy={captain ? (offWords ?? undefined) : who}
                page={() => input.ref.current}
                onRefusal={setAddressRefusal}
                pending={launched?.pending}
                onPendingDone={pendingDone}
                suggest={importedSuggestions(thisMac)}
              />
            </div>
            {pointOffered && (
              <PagePointAtButton point={point} site={fact.site} off={offWords ?? undefined} />
            )}
            <RowMenu
              label={m.cardBrowserMore()}
              word={m.cardBrowserMore()}
              items={[
                {
                  id: "fit",
                  label: fit ? m.cardBrowserActualSize() : m.cardBrowserFit(),
                  onSelect: () => setFit(!fit),
                },
                // A browser the captain opened stops with its Close.
                ...(launched
                  ? []
                  : [
                      {
                        id: "stop",
                        label: m.cardBrowserStop(),
                        onSelect: () => void stop(),
                        ...(offWords ? { disabled: true, detail: offWords } : {}),
                      },
                    ]),
                { id: "copy", label: m.cardBrowserCopyAddress(), onSelect: copyAddress },
                {
                  id: "report",
                  label: m.cardBrowserReport(),
                  onSelect: () => useShellStore.getState().beginDraft(REPORT_PROBLEM_DRAFT),
                },
              ]}
            />
          </div>
          {question && (
            <div
              data-browser-sharing=""
              style={{
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
                minHeight: sharingHeight,
                gap: "var(--space-2)",
                padding: "0 var(--space-3)",
                borderBottom: "1px solid var(--line-1)",
                background: "var(--captain-dim)",
                fontSize: "var(--text-sm)",
                color: "var(--fg-1)",
                flexShrink: 0,
                minWidth: 0,
              }}
            >
              <p style={{ margin: 0, lineHeight: "var(--leading-normal)" }}>
                {m.cardBrowserCrewmateCannotSee()} {RETURN_CONTROL_NOTICE}
              </p>
              {kept && (
                <fieldset
                  data-browser-rule=""
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "var(--space-3)",
                    flexWrap: "wrap",
                    margin: 0,
                    padding: 0,
                    border: "none",
                    minWidth: 0,
                    fontSize: "var(--text-xs)",
                    color: "var(--fg-2)",
                  }}
                >
                  <legend style={{ ...LINE, float: "inline-start", padding: 0, maxWidth: "100%" }}>
                    {signInRuleLegend(fact.keepAs ?? fact.site, signInPlace(fact, place))}
                  </legend>
                  {(
                    [
                      [true, USE_WITHOUT_ASKING_LABEL],
                      [false, ASK_EACH_TIME_LABEL],
                    ] as const
                  ).map(([value, label]) => (
                    <label
                      key={label}
                      data-browser-rule-option={value ? "automatic" : "ask"}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "var(--space-1)",
                        color: automatic === value ? "var(--fg-1)" : "var(--fg-2)",
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="radio"
                        name={`browser-rule-${taskId}`}
                        checked={automatic === value}
                        onChange={() => setRuleFor({ key: currentKey, automatic: value })}
                        style={{ margin: 0, flex: "none", accentColor: "var(--accent)" }}
                      />
                      {label}
                    </label>
                  ))}
                  {listed !== undefined && (
                    <Button variant="ghost" size="sm" onClick={openSavedSignIns}>
                      {m.cardBrowserManage()}
                    </Button>
                  )}
                </fieldset>
              )}
            </div>
          )}
          {launched && (
            <div
              data-browser-private=""
              style={{
                display: "flex",
                alignItems: "center",
                gap: "var(--space-2)",
                height: CHROME_HEIGHT,
                padding: "0 var(--space-3)",
                borderBottom: "1px solid var(--line-1)",
                background: "var(--captain-dim)",
                fontSize: "var(--text-sm)",
                color: "var(--fg-1)",
                flexShrink: 0,
                minWidth: 0,
                boxSizing: "border-box",
              }}
            >
              <span style={{ ...LINE, flex: "1 1 auto" }}>
                {m.cardBrowserLaunchPrivate()}
                {fact.keeping && (
                  <span data-browser-keeping={fact.keeping} style={{ color: "var(--fg-2)" }}>
                    {" · "}
                    {m.cardBrowserLaunchKeeping({ site: fact.keeping })}
                  </span>
                )}
              </span>
              <TaskBrowserLaunchedSignIns
                fact={fact}
                signingIn={signingIn}
                onSignIn={(choice) => void signIn(choice)}
              />
              {fact.give && !giving && (
                <Button
                  variant="secondary"
                  size="sm"
                  ref={giveOpen}
                  data-browser-give-open=""
                  onClick={() => setGiving(true)}
                  style={{ flexShrink: 0 }}
                >
                  {m.cardBrowserGive()}
                </Button>
              )}
            </div>
          )}
          {launched && giving && fact.give && handle && (
            <TaskBrowserGive
              taskId={taskId}
              fact={fact}
              handle={handle}
              onClose={() => {
                setGiving(false);
                setRefocusGive(true);
              }}
            />
          )}
          {notice}
          {asks}
          {/* The page's dialog sits over its picture, so the page keeps its room. */}
          <div
            style={{
              position: "relative",
              display: "flex",
              // While the give panel is open the page takes only the room it leaves.
              flex: giving ? "1 1 0" : "1 1 auto",
              minHeight: 0,
              minWidth: 0,
              maxHeight: pageMaxHeight(
                notice !== null,
                sharingHeight,
                topHeight,
                (folded ? lineHeight + 1 : 0) + asksHeight,
              ),
            }}
          >
            <div
              ref={input.ref}
              data-browser-page=""
              data-browser-input={captain && offWords === null && !point.on ? "captain" : undefined}
              data-browser-off={captain && offWords !== null ? "" : undefined}
              // Under the captain's control the page takes the keyboard and pointer
              // as they come, unless changes are off or Point at holds its picture.
              role={captain && offWords === null && !point.on ? "application" : undefined}
              tabIndex={captain && offWords === null && !point.on ? 0 : undefined}
              {...input.handlers}
              style={{
                // Point at's marks sit over the picture wherever it is drawn.
                position: "relative",
                display: "flex",
                justifyContent: fit ? "center" : "flex-start",
                alignItems: "flex-start",
                background: "var(--bg-1)",
                maxHeight: pageMaxHeight(
                  notice !== null,
                  sharingHeight,
                  topHeight,
                  (folded ? lineHeight + 1 : 0) + asksHeight,
                ),
                overflow: fit ? "hidden" : "auto",
                minHeight: 0,
                minWidth: 0,
                flex: "1 1 auto",
                outline: "none",
              }}
            >
              <canvas
                ref={canvas}
                width={TASK_BROWSER_PAGE.width}
                height={TASK_BROWSER_PAGE.height}
                data-browser-canvas=""
                data-browser-fit={fit ? "fit" : "actual"}
                aria-label={
                  captain
                    ? offWords
                      ? m.cardBrowserPageYoursOff({ site: fact.site, off: offWords })
                      : m.cardBrowserPageYours({ site: fact.site })
                    : m.cardBrowserPageWatching({ site: fact.site })
                }
                role="img"
                style={{
                  display: "block",
                  flex: "none",
                  width: `var(--browser-page-width, ${TASK_BROWSER_PAGE.width}px)`,
                  height: "auto",
                  aspectRatio: `var(--browser-page-aspect, ${TASK_BROWSER_PAGE.width / TASK_BROWSER_PAGE.height})`,
                  ...(fit
                    ? {
                        maxWidth: `min(100%, calc(${pageMaxHeight(
                          notice !== null,
                          sharingHeight,
                          topHeight,
                          (folded ? lineHeight + 1 : 0) + asksHeight,
                        )} * var(--browser-page-aspect, ${TASK_BROWSER_PAGE.width / TASK_BROWSER_PAGE.height})))`,
                      }
                    : {}),
                }}
              />
              {point.on && (
                <PagePointAtLayer
                  point={point}
                  owner={noteOwner}
                  canvas={canvasNode}
                  shows={captain}
                  pictures={to !== "firstmate"}
                  openColumn={() => {
                    if (folded) column?.onToggle(true, false);
                  }}
                />
              )}
            </div>
            {dialog && (
              <TaskBrowserDialog
                key={dialog.id}
                taskId={taskId}
                dialog={dialog}
                off={offWords}
                offNote={offNote}
                page={input.ref}
              />
            )}
          </div>
          {folded && (
            // Folded, the request is its latest line and its field under the
            // page, and the page keeps the stage's width.
            <div
              ref={lineRef}
              style={{ borderTop: "1px solid var(--line-1)", flexShrink: 0, minWidth: 0 }}
            >
              {column &&
                (to === "card" ? (
                  docked?.line
                ) : to === "firstmate" ? (
                  <FirstmateLane
                    taskId={taskId}
                    dock={{ folded: true, onToggle: column.onToggle }}
                  />
                ) : (
                  <CrewmateView
                    taskId={taskId}
                    dock={{ folded: true, onToggle: column.onToggle }}
                  />
                ))}
            </div>
          )}
          <div
            data-browser-foot=""
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--space-2)",
              height: FOOT_HEIGHT,
              padding: "0 var(--space-3)",
              borderTop: "1px solid var(--line-1)",
              fontSize: "var(--text-sm)",
              flexShrink: 0,
              minWidth: 0,
            }}
          >
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: "var(--text-xs)",
                color: "var(--fg-3)",
                flexShrink: 0,
              }}
            >
              {detail?.key}
            </span>
            {point.on ? (
              // While the picture is held, the line says how to mark it.
              <PagePointAtHint point={point} owner={noteOwner} />
            ) : (
              <span
                role={inputWarning ? "status" : undefined}
                title={inputWarning}
                style={{ ...LINE, flex: 1, color: inputWarning ? "var(--warn)" : "var(--fg-2)" }}
              >
                {inputWarning ?? detail?.title}
              </span>
            )}
            <button type="button" style={LINK} data-browser-record="" onClick={openRecord}>
              {m.cardBrowserRecord()}
            </button>
            {!launched && (
              <span data-browser-sign-ins="" style={{ color: "var(--fg-3)", whiteSpace: "nowrap" }}>
                · {signInCaption(fact, captain, signInPlace(fact, place))}
              </span>
            )}
          </div>
          {(refusal || saveWarning || (captain && offNote)) && (
            <div
              role="status"
              data-browser-passing=""
              style={{ padding: "var(--space-2) var(--space-3)", color: "var(--fg-2)" }}
            >
              {/* The page takes no input while changes are off: the line says why. */}
              {refusal ?? saveWarning ?? offNote}
            </div>
          )}
        </div>
        {column?.open && (
          // The column takes the page's height and scrolls inside it, so the
          // request never makes the view taller than the page makes it.
          <aside
            data-browser-request={docked?.cardId}
            style={{
              position: "relative",
              flex: "none",
              // Its hairline inside its width, so the page keeps all the rest.
              boxSizing: "border-box",
              width: column.width,
              borderInlineStart: "1px solid var(--line-2)",
            }}
          >
            <div
              style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column" }}
            >
              {to && (
                <BrowserColumnHead
                  taskId={taskId}
                  targets={targets}
                  to={to}
                  onTo={(next) =>
                    useShellStore
                      .getState()
                      .setBrowserColumnTo(taskId, next, docked?.cardId ?? null)
                  }
                  onFold={(byKey) => column.onToggle(false, byKey)}
                />
              )}
              <div
                style={{ flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column" }}
              >
                {to === "card" ? (
                  docked?.column
                ) : to === "firstmate" ? (
                  <FirstmateLane
                    taskId={taskId}
                    dock={{ folded: false, onToggle: column.onToggle }}
                  />
                ) : (
                  <CrewmateView
                    taskId={taskId}
                    dock={{ folded: false, onToggle: column.onToggle }}
                  />
                )}
              </div>
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}
