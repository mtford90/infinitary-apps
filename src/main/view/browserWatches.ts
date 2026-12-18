import type { BrowserViewer } from "@core/browser/browserViews";
import { parseInvokeRequest } from "@shared/ipc";
import {
  browserLaunchResultSchema,
  type TaskBrowserDisplay,
  type TaskBrowserSize,
  taskBrowserFrameSchema,
} from "@shared/taskBrowser";

/** The three requests a window's view of a task's browser makes. */
export type BrowserWatchChannel = "inf:browser:watch" | "inf:browser:unwatch" | "inf:browser:size";

export function isBrowserWatchChannel(channel: string): channel is BrowserWatchChannel {
  return (
    channel === "inf:browser:watch" ||
    channel === "inf:browser:unwatch" ||
    channel === "inf:browser:size"
  );
}

/**
 * Every window here watching a task's browser through one connection
 * (docs/view.md, "A task's browser on a view"): the first mate hears one
 * watch per task, the end of the last, and every room a window asks for;
 * each picture it sends goes to the windows here that watch that task. A
 * new connection forgot every watch, so each is asked again there.
 *
 * The first mate holds a browser the captain opened for the whole
 * connection, so the loss of the window that opened it is said here, as
 * its Close, once no other window here holds it (docs/task-browser.md, "A
 * browser you open"); hiding its view only ends the watch.
 */
type WindowWatch = { room: TaskBrowserSize | null; display?: TaskBrowserDisplay };

export class BrowserWatches {
  /** Each task watched here, with the room each window's maximized view last asked for. */
  private readonly watching = new Map<string, Map<BrowserViewer, WindowWatch>>();
  /** Each browser the captain opened from a window here, with the windows that hold it. */
  private readonly launched = new Map<string, Set<BrowserViewer>>();
  private readonly viewers = new WeakSet<BrowserViewer>();

  constructor(
    private readonly invoke: (
      channel: BrowserWatchChannel | "inf:browser:stop",
      args: unknown[],
    ) => Promise<unknown>,
    /** A first mate known not to show its task's browsers here: nothing is asked of it. */
    private readonly waitsThere: () => boolean = () => false,
    private readonly sendsDisplay: () => boolean = () => false,
  ) {}

  /** A window's watch of a task's browser, its end, or the room its maximized view gives the page. */
  async view(
    channel: BrowserWatchChannel,
    rawArgs: unknown[],
    viewer: BrowserViewer,
  ): Promise<unknown> {
    if (channel === "inf:browser:unwatch") {
      const [taskId] = parseInvokeRequest(channel, rawArgs);
      this.unwatch(viewer, taskId);
      return { ok: true };
    }
    if (channel === "inf:browser:size") {
      const [taskId, size] = parseInvokeRequest(channel, rawArgs);
      const viewers = this.watching.get(taskId);
      const watch = viewers?.get(viewer);
      if (!watch) return { ok: true };
      watch.room = size;
      return this.invoke("inf:browser:size", [taskId, size]);
    }
    const [taskId, display] = parseInvokeRequest(channel, rawArgs);
    if (this.waitsThere()) return { watching: false };
    this.follow(viewer);
    const viewers = this.watching.get(taskId) ?? new Map<BrowserViewer, WindowWatch>();
    const first = viewers.size === 0;
    const watch = viewers.get(viewer) ?? { room: null };
    if (display) watch.display = display;
    viewers.set(viewer, watch);
    this.watching.set(taskId, viewers);
    // Kept while out of reach: the next welcome asks again.
    if (!first && !(display && this.sendsDisplay())) return { watching: true };
    return this.invoke("inf:browser:watch", this.watchArgs(taskId, viewers));
  }

  /** The first mate's answer to a window here that opened a browser of the captain's own. */
  launchedFrom(viewer: BrowserViewer, answer: unknown): void {
    const launch = browserLaunchResultSchema.safeParse(answer);
    if (!launch.success || !launch.data.ok) return;
    this.follow(viewer);
    const holders = this.launched.get(launch.data.taskId) ?? new Set<BrowserViewer>();
    holders.add(viewer);
    this.launched.set(launch.data.taskId, holders);
  }

  /**
   * The first mate's answer to a window here reading a browser the captain
   * opened (`inf:browser:launched`): none means it ended, whatever ended
   * it, so no window here holds it any more and its loss asks nothing.
   */
  launchedRead(rawArgs: unknown[], answer: unknown): void {
    if (answer !== null) return;
    const [taskId] = parseInvokeRequest("inf:browser:launched", rawArgs);
    this.launched.delete(taskId);
  }

  /** One picture from the first mate, for the windows here that watch its task. */
  show(payload: unknown): void {
    const frame = taskBrowserFrameSchema.safeParse(payload);
    if (!frame.success) return;
    for (const [viewer, { display }] of this.watching.get(frame.data.taskId) ?? []) {
      if (
        !frame.data.resting ||
        (display && display.width > frame.data.width && display.height > frame.data.height)
      )
        viewer.show(frame.data);
    }
  }

  /** Every watch again, on a connection the first mate just welcomed. */
  again(): void {
    for (const [taskId, viewers] of this.watching) {
      const room = [...viewers.values()].findLast((watch) => watch.room !== null)?.room ?? null;
      void this.invoke("inf:browser:watch", this.watchArgs(taskId, viewers))
        .then(() => (room ? this.invoke("inf:browser:size", [taskId, room]) : undefined))
        .catch(() => {
          // Asked again at the next welcome.
        });
    }
  }

  /** Every watch here, for the connection that carries on from this one; its welcome asks each again. */
  handTo(next: BrowserWatches): void {
    for (const [taskId, viewers] of this.watching)
      for (const [viewer, watch] of viewers) next.adopt(taskId, viewer, watch);
    for (const [taskId, holders] of this.launched)
      for (const viewer of holders) next.launchedFrom(viewer, { ok: true, taskId });
    this.watching.clear();
    this.launched.clear();
  }

  clear(): void {
    this.watching.clear();
    this.launched.clear();
  }

  private follow(viewer: BrowserViewer): void {
    if (this.viewers.has(viewer)) return;
    this.viewers.add(viewer);
    viewer.onGone(() => this.gone(viewer));
  }

  private unwatch(viewer: BrowserViewer, taskId: string): void {
    const viewers = this.watching.get(taskId);
    if (!viewers?.delete(viewer)) return;
    if (viewers.size > 0) {
      if (this.sendsDisplay())
        void this.invoke("inf:browser:watch", this.watchArgs(taskId, viewers)).catch(
          () => undefined,
        );
      return;
    }
    this.watching.delete(taskId);
    this.invoke("inf:browser:unwatch", [taskId]).catch(() => {
      // Out of reach: the first mate forgot the watch with the connection.
    });
  }

  private watchArgs(taskId: string, viewers: Map<BrowserViewer, WindowWatch>): unknown[] {
    let width = 0;
    let height = 0;
    if (this.sendsDisplay()) {
      for (const { display } of viewers.values()) {
        if (!display) continue;
        width = Math.max(width, display.width);
        height = Math.max(height, display.height);
      }
    }
    return width && height ? [taskId, { width, height }] : [taskId];
  }

  private adopt(taskId: string, viewer: BrowserViewer, watch: WindowWatch): void {
    this.follow(viewer);
    const viewers = this.watching.get(taskId) ?? new Map<BrowserViewer, WindowWatch>();
    viewers.set(viewer, watch);
    this.watching.set(taskId, viewers);
  }

  /** A window that loaded another document or closed: its watches end, and the browsers it alone held. */
  private gone(viewer: BrowserViewer): void {
    this.viewers.delete(viewer);
    for (const taskId of [...this.watching.keys()]) this.unwatch(viewer, taskId);
    for (const [taskId, holders] of [...this.launched]) {
      if (!holders.delete(viewer) || holders.size > 0) continue;
      this.launched.delete(taskId);
      this.invoke("inf:browser:stop", [taskId]).catch(() => {
        // Out of reach: the first mate let go of the connection's hold with it.
      });
    }
  }
}
