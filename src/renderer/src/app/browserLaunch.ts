import * as m from "@shared/i18n/messages.generated";
import type { BrowserLaunch, BrowserLaunchResult, TaskBrowserFact } from "@shared/taskBrowser";
import { isView } from "../devices/viewWords";
import { giveFocusBack } from "../plugins/frames/frameFocus";
import { landLostFocus } from "./focusLanding";
import { focusTakenElsewhere } from "./focusRecovery";
import { windowCommandRefusal } from "./shellCommands";
import { centerView, type EntryFrom, stackEntry, taskEntryFrom } from "./stack";
import { type ShellState, type ShellView, useShellStore } from "./store";

/**
 * What the view of a browser the captain opened does once its address field
 * takes typing: focus it, or open the first mate's address there as if the
 * captain had typed it, under the same address rules and refusals.
 */
export type LaunchPending = { focus: true } | { open: string };

/**
 * The browser the captain opened in this window, what its view does next,
 * and its fact, which only this window reads (`inf:browser:launched`):
 * absent until the first read answers.
 */
export type LaunchedBrowser = {
  taskId: string;
  pending?: LaunchPending;
  fact?: TaskBrowserFact;
  /** Give to crewmate is on its way (`launchGiving`). */
  giving?: true;
};

/**
 * Where the browser the captain opened was opened from, until its view
 * leaves the stage: the window's view, its Settings section and the
 * control that had focus. A card or the conversation it came from comes
 * back by the stage's own return (`from`, the conversation's `opened`);
 * Hide and Close then bring back the rest (docs/task-browser.md, "A
 * browser you open").
 */
type LaunchSource = {
  taskId: string;
  view: ShellView;
  section?: string;
  focus: Element | null;
  name?: ControlName;
};
let source: LaunchSource | null = null;

/** What names a control apart from where it stands, so it is found again once its view draws anew. */
type ControlName = { tag: string; marks: [string, string][]; text?: string };
// No id: React's useId draws a new one each time the view draws anew, so the Settings tab came back under another.
const NAMING = ["name", "role", "aria-label", "title", "data-settings-tab"];

function nameOf(element: Element | null): ControlName | undefined {
  if (!element || element === document.body) return undefined;
  const marks = NAMING.flatMap((mark): [string, string][] => {
    const value = element.getAttribute(mark);
    return value ? [[mark, value]] : [];
  });
  const text = element.textContent?.trim().slice(0, 80);
  // A control with nothing that names it is not found again.
  if (marks.length === 0 && !text) return undefined;
  return { tag: element.tagName, marks, ...(text ? { text } : {}) };
}

/**
 * The control that had focus: itself, or the one control that bears its
 * name once its view drew anew. Two that bear it, or none, find nothing.
 */
function focusOf(back: LaunchSource): Element | null {
  if (back.focus?.isConnected) return back.focus;
  const name = back.name;
  if (!name) return null;
  const found = [...document.getElementsByTagName(name.tag)].filter(
    (element) =>
      name.marks.every(([mark, value]) => element.getAttribute(mark) === value) &&
      (element.textContent?.trim().slice(0, 80) || undefined) === name.text,
  );
  return found.length === 1 ? (found[0] ?? null) : null;
}

function browserShown(s: ShellState, taskId: string): boolean {
  return s.view === "home" && centerView(s) === "stack" && stackEntry(s)?.browserTaskId === taskId;
}

/**
 * Open browser (docs/task-browser.md, "A browser you open"), or this
 * window's answer to the first mate's `ask`: the browser comes to the front
 * of the stage, a new one or the one already open, with its address field
 * focused or the asked address opening. Why nothing opened shows under the
 * input.
 */
export async function openBrowser(ask?: string): Promise<void> {
  const start = useShellStore.getState();
  const section = document
    .querySelector('[data-settings-tab][aria-selected="true"]')
    ?.getAttribute("data-settings-tab");
  const focus = document.activeElement;
  const name = nameOf(focus);
  const from: Omit<LaunchSource, "taskId"> = {
    view: start.view,
    ...(start.view === "settings" && section ? { section } : {}),
    focus,
    ...(name ? { name } : {}),
  };
  const shown =
    start.view === "home" && centerView(start) === "stack" ? stackEntry(start) : undefined;
  const request: BrowserLaunch = { title: m.cardBrowserWord(), ...(ask ? { ask } : {}) };
  const result: BrowserLaunchResult = await window.infinitary.browser
    .launch(request)
    .catch(() => ({ ok: false as const, text: m.cardBrowserLaunchFailed() }));
  if (!result.ok) {
    useShellStore.setState({ browserLaunchNotice: result.text });
    return;
  }
  // Opened again from its own view, it keeps where it first came from.
  const again = shown?.browserTaskId === result.taskId;
  if (!again) source = { taskId: result.taskId, ...from };
  const opener: EntryFrom | undefined = again
    ? taskEntryFrom(start, result.taskId)
    : shown && { cardId: shown.id };
  const pending: LaunchPending = result.address ? { open: result.address } : { focus: true };
  const before = useShellStore.getState().launchedBrowser;
  const fact = before?.taskId === result.taskId ? before.fact : undefined;
  useShellStore.setState({
    launchedBrowser: { taskId: result.taskId, pending, ...(fact ? { fact } : {}) },
    browserLaunchNotice: null,
  });
  readFact(result.taskId);
  const s = useShellStore.getState();
  if (s.view !== "home") s.setView("home");
  s.openBrowserView(result.taskId, opener);
}

/** Frames the control that had focus may take to draw again before the window's own landing has it. */
const RETURN_FRAMES = 30;

/**
 * The view of the browser the captain opened left the stage while it was
 * shown, by Hide or Close: the view it was opened from comes back, then
 * the control that had focus (`focusOf`), unless the captain pressed a key
 * or the pointer meanwhile. One that is gone leaves focus to the window's
 * own landing (`landLostFocus`). Left in another way, nothing moves.
 */
function returnToSource(before: ShellState, now: ShellState): void {
  const back = source;
  if (!back) return;
  const held = (s: ShellState) =>
    s.records.some((record) => "browserTaskId" in record && record.browserTaskId === back.taskId);
  if (held(now) || !held(before)) return;
  source = null;
  if (!browserShown(before, back.taskId)) return;
  if (back.view === "settings")
    useShellStore.setState({ view: "settings", settingsSection: back.section ?? null });
  if (!back.focus || back.focus === document.body) return;
  // The view it returns to draws over the next frames; a press of the captain's own is newer.
  let pressed = false;
  const press = () => {
    pressed = true;
  };
  window.addEventListener("keydown", press, true);
  window.addEventListener("pointerdown", press, true);
  let frames = RETURN_FRAMES;
  const land = () => {
    const done = pressed || giveFocusBack(focusOf(back)) || --frames <= 0;
    if (!done) {
      requestAnimationFrame(land);
      return;
    }
    window.removeEventListener("keydown", press, true);
    window.removeEventListener("pointerdown", press, true);
    if (frames <= 0 && !pressed && !focusTakenElsewhere()) landLostFocus();
  };
  requestAnimationFrame(land);
}

/** Each read's turn: only the newest read's answer is kept. */
let reading = 0;

/** Reads the launched browser's fact again; a browser that has ended ends here too. */
function readFact(taskId: string): void {
  const turn = ++reading;
  void window.infinitary.browser
    .launched(taskId)
    .then((fact) => {
      const now = useShellStore.getState().launchedBrowser;
      if (turn !== reading || now?.taskId !== taskId) return;
      // A page given to its crewmate reads as gone here before the give answers.
      if (fact === null && now.giving) return;
      if (fact === null) launchedBrowserEnded(taskId);
      else useShellStore.setState({ launchedBrowser: { ...now, fact } });
    })
    .catch(() => undefined);
}

/** The view has done what the launch asked of it. */
export function launchPendingDone(taskId: string): void {
  const launched = useShellStore.getState().launchedBrowser;
  if (launched?.taskId !== taskId || !launched.pending) return;
  const { pending: _done, ...rest } = launched;
  useShellStore.setState({ launchedBrowser: rest });
}

/**
 * Give to crewmate on the browser the captain opened is on its way, or has
 * answered (docs/task-browser.md, "Giving a page to a crewmate"): while it
 * runs, a read that finds the browser no longer theirs alone waits for its
 * answer; once it is refused, the browser is read again.
 */
export function launchGiving(taskId: string, giving: boolean): void {
  const now = useShellStore.getState().launchedBrowser;
  if (now?.taskId !== taskId) return;
  const { giving: _was, ...rest } = now;
  useShellStore.setState({ launchedBrowser: giving ? { ...rest, giving: true } : rest });
  if (!giving) readFact(taskId);
}

/** The tasks this window gave the page of a browser it opened to, as it was (`gaveHere`). */
const givenHere = new Set<string>();

/**
 * The page itself went to the crewmate of the browser's own task: its view
 * stays, now as that task's browser, which every view of the task reads.
 */
export function launchedBrowserGiven(taskId: string): void {
  if (useShellStore.getState().launchedBrowser?.taskId !== taskId) return;
  givenHere.add(taskId);
  useShellStore.setState({ launchedBrowser: null });
}

/**
 * Whether this window gave the page of the task's browser to its crewmate
 * as it was: the given page's own title is this window's to read
 * (`useOwnTitle`), which a window that loaded again forgets.
 */
export function gaveHere(taskId: string): boolean {
  return givenHere.has(taskId);
}

/**
 * The browser the captain opened has ended - Close, its task closing, the
 * policy or the app - so its view goes and the watch is let go. Another
 * task's ending changes nothing.
 */
export function launchedBrowserEnded(taskId: string): void {
  const s = useShellStore.getState();
  if (s.launchedBrowser?.taskId !== taskId) return;
  useShellStore.setState({ launchedBrowser: null });
  s.closeBrowserView(taskId);
}

/**
 * The first mate's asked browser, told to every window by its id: only this
 * computer's own window answers, opening it as Open browser does, or saying
 * it is busy - a dialog, command search or a key being recorded - or not on
 * screen, so the first mate tells the captain instead of a page opening
 * where nobody sees it.
 */
export function answerLaunchAsk(ask: string): void {
  const s = useShellStore.getState();
  if (isView(s.thisMac)) return;
  const refused =
    document.visibilityState !== "visible"
      ? ("away" as const)
      : windowCommandRefusal("browser.open", s) !== null
        ? ("busy" as const)
        : undefined;
  if (refused) {
    void window.infinitary.browser
      .launch({ title: m.cardBrowserWord(), ask, refused })
      .catch(() => undefined);
    return;
  }
  void openBrowser(ask);
}

/**
 * While the window runs: answers the first mate's asked browsers, reads
 * the launched browser's fact again on each change to it, shown or hidden,
 * and brings back where it was opened from when its view leaves.
 */
export function followLaunchedBrowser(): () => void {
  const off = window.infinitary.events.on((event) => {
    if (event.type === "browser_launch_asked") answerLaunchAsk(event.ask);
    if (
      event.type === "task_browser" &&
      useShellStore.getState().launchedBrowser?.taskId === event.taskId
    )
      readFact(event.taskId);
  });
  const offStage = useShellStore.subscribe((now, before) => returnToSource(before, now));
  return () => {
    off();
    offStage();
  };
}
