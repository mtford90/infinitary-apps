import type { CallLive } from "@shared/liveVoice";
import type { TaskBrowserDisplay, TaskBrowserFrame, TaskBrowserSize } from "@shared/taskBrowser";
import type { BrowserFrameSink } from "./taskBrowsers";

/**
 * Whoever watches a task's browser (docs/task-browser.md, "The view"): a
 * window on the first mate's computer, or a connection from a computer that
 * controls it. Its pictures go to it alone.
 */
export type BrowserViewer = {
  show(frame: TaskBrowserFrame): void;
  /**
   * Hears it go once: its window loads another document or closes, its
   * connection drops. A viewer that watches again afterwards is heard again.
   */
  onGone(listener: () => void): void;
  /**
   * A call this viewer started says its state and speech here alone
   * (docs/live-voice.md); a viewer that cannot hear one starts no call.
   */
  hear?(live: CallLive): void;
  /** The contract changes its connection's hello listed, for a viewer on one. */
  readonly changes?: readonly string[];
};

/** The browsers a viewer watches: this computer's and those of tasks on other computers. */
export type WatchedBrowsers = {
  watch(taskId: string, sink: BrowserFrameSink): () => void;
  displayChanged?(taskId: string): void;
  sizeView(taskId: string, sink: BrowserFrameSink, size: TaskBrowserSize | null): void;
  /**
   * A browser the captain opened, held while its viewer lives; nothing for
   * any other. `ended` is told once it ends, whatever ends it.
   */
  holdLaunched?(taskId: string, ended: () => void): (() => void) | undefined;
};

type Watch = {
  sink: BrowserFrameSink;
  unwatch: () => void;
  display?: TaskBrowserDisplay | undefined;
};

/**
 * The one path every view watches a task's browser by (`inf:browser:watch`,
 * `inf:browser:unwatch`, `inf:browser:size`): each viewer's watches, ended
 * when it unwatches or goes, so a page never sends pictures to nobody. The
 * browsers keep a watched page from its idle stop, and lay it out at the
 * room a watch asks for until that watch ends. A browser the captain
 * opened is held by the viewer that first watched it until that viewer
 * goes (docs/task-browser.md, "A browser you open"): its unwatch, the
 * view's Hide, stops the pictures and leaves the page running.
 */
export class BrowserViews {
  private readonly watches = new Map<BrowserViewer, Map<string, Watch>>();
  private readonly holds = new Map<BrowserViewer, Map<string, () => void>>();

  constructor(private readonly browsers: () => WatchedBrowsers | undefined) {}

  /** Starts sending the task's pictures to the viewer; false when there are no task browsers. */
  watch(
    viewer: BrowserViewer,
    taskId: string,
    display?: TaskBrowserDisplay,
  ): { watching: boolean } {
    const browsers = this.browsers();
    if (!browsers) return { watching: false };
    let mine = this.watches.get(viewer);
    if (!mine) {
      mine = new Map();
      this.watches.set(viewer, mine);
      viewer.onGone(() => this.forget(viewer));
    }
    const known = mine.get(taskId);
    if (known) {
      if (known.display?.width !== display?.width || known.display?.height !== display?.height) {
        known.display = display;
        browsers.displayChanged?.(taskId);
      }
    } else {
      const sink: BrowserFrameSink = (frame) => viewer.show({ taskId, ...frame });
      sink.display = () => {
        const current = mine?.get(taskId);
        return current ? current.display : display;
      };
      mine.set(taskId, { sink, display, unwatch: browsers.watch(taskId, sink) });
    }
    const held = this.holds.get(viewer) ?? new Map<string, () => void>();
    if (!held.has(taskId)) {
      // A browser that ended is no longer the viewer's to let go of.
      const release = browsers.holdLaunched?.(taskId, () => {
        held.delete(taskId);
        if (held.size === 0 && this.holds.get(viewer) === held) this.holds.delete(viewer);
      });
      if (release) {
        held.set(taskId, release);
        this.holds.set(viewer, held);
      }
    }
    return { watching: true };
  }

  unwatch(viewer: BrowserViewer, taskId: string): void {
    const mine = this.watches.get(viewer);
    mine?.get(taskId)?.unwatch();
    mine?.delete(taskId);
  }

  /** The room the viewer's maximized view gives the page; only a watch it holds may ask. */
  size(viewer: BrowserViewer, taskId: string, size: TaskBrowserSize | null): void {
    const watch = this.watches.get(viewer)?.get(taskId);
    if (watch) this.browsers()?.sizeView(taskId, watch.sink, size);
  }

  private forget(viewer: BrowserViewer): void {
    for (const release of this.holds.get(viewer)?.values() ?? []) release();
    this.holds.delete(viewer);
    for (const watch of this.watches.get(viewer)?.values() ?? []) watch.unwatch();
    this.watches.delete(viewer);
  }
}
