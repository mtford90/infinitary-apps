import * as m from "@shared/i18n/messages.generated";
import type { BrowserLaunch, BrowserLaunchResult, TaskBrowserFact } from "@shared/taskBrowser";
import { holdBrowserWatch } from "../cards/browserWatch";
import { isView } from "../devices/viewWords";
import { windowCommandRefusal } from "./shellCommands";
import { useShellStore } from "./store";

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
export type LaunchedBrowser = { taskId: string; pending?: LaunchPending; fact?: TaskBrowserFact };

/**
 * The watch this window holds on the browser the captain opened, from its
 * launch until it ends: Hide puts the view away and the page keeps running,
 * while the window's loss lets the core end it (docs/task-browser.md, "A
 * browser you open").
 */
let held: { taskId: string; release: () => void } | null = null;

function hold(taskId: string): void {
  if (held?.taskId === taskId) return;
  held?.release();
  held = { taskId, release: holdBrowserWatch(taskId) };
}

/**
 * Open browser (docs/task-browser.md, "A browser you open"), or this
 * window's answer to the first mate's `ask`: the browser comes to the front
 * of the stage, a new one or the one already open, with its address field
 * focused or the asked address opening. Why nothing opened shows under the
 * input.
 */
export async function openBrowser(ask?: string): Promise<void> {
  const request: BrowserLaunch = { title: m.cardBrowserWord(), ...(ask ? { ask } : {}) };
  const result: BrowserLaunchResult = await window.infinitary.browser
    .launch(request)
    .catch(() => ({ ok: false as const, text: m.cardBrowserLaunchFailed() }));
  if (!result.ok) {
    useShellStore.setState({ browserLaunchNotice: result.text });
    return;
  }
  hold(result.taskId);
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
  s.openBrowserView(result.taskId);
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
 * The browser the captain opened has ended - Close, its task closing, the
 * policy or the app - so its view goes and the watch is let go. Another
 * task's ending changes nothing.
 */
export function launchedBrowserEnded(taskId: string): void {
  const s = useShellStore.getState();
  if (s.launchedBrowser?.taskId !== taskId) return;
  if (held?.taskId === taskId) {
    held.release();
    held = null;
  }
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
 * While the window runs: answers the first mate's asked browsers, and reads
 * the launched browser's fact again on each change to it, shown or hidden.
 */
export function followLaunchedBrowser(): () => void {
  return window.infinitary.events.on((event) => {
    if (event.type === "browser_launch_asked") answerLaunchAsk(event.ask);
    if (
      event.type === "task_browser" &&
      useShellStore.getState().launchedBrowser?.taskId === event.taskId
    )
      readFact(event.taskId);
  });
}
