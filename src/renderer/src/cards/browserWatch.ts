/**
 * This window's watches of task browsers, counted (docs/task-browser.md, "A
 * browser you open"). The main process keeps one watch per window and task
 * and ends it on the first unwatch, so a view and the hold that keeps a
 * hidden browser the captain opened share one watch here: the window asks
 * to watch on the first hold and to stop on the last release.
 */
const holds = new Map<string, number>();

/** Holds `taskId`'s watch until the answered release runs; a second release does nothing. */
export function holdBrowserWatch(taskId: string): () => void {
  const count = holds.get(taskId) ?? 0;
  holds.set(taskId, count + 1);
  if (count === 0) void window.infinitary.browser.watch(taskId).catch(() => undefined);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (holds.get(taskId) ?? 1) - 1;
    if (left > 0) {
      holds.set(taskId, left);
      return;
    }
    holds.delete(taskId);
    void window.infinitary.browser.unwatch(taskId).catch(() => undefined);
  };
}
