import type { HostBrowserFrame, HostBrowserViewport } from "../host";
import type { Browser } from "./browserRecord";
import type { BrowserFrameSink } from "./taskBrowserOptions";

export function startBrowserWatch(
  browsers: ReadonlyMap<string, Browser>,
  watchers: ReadonlyMap<string, ReadonlySet<BrowserFrameSink>>,
  taskId: string,
  browser: Browser,
): void {
  if (browser.stopWatching || browsers.get(taskId) !== browser) return;
  const { current: entry, viewScope } = browser;
  const current = () => browsers.get(taskId) === browser && browser.viewScope === viewScope;
  const sinks = () => watchers.get(taskId) ?? [];
  const scaleFor = (sink: BrowserFrameSink) => {
    const display = sink.display?.();
    return display
      ? Math.min(2, display.width / browser.size.width, display.height / browser.size.height)
      : 1;
  };
  const show = (frame: HostBrowserFrame) => {
    if (!current() || frame.width !== browser.size.width || frame.height !== browser.size.height)
      return;
    for (const sink of sinks()) {
      if (!frame.resting || scaleFor(sink) > 1) sink({ ...frame, viewScope });
    }
  };
  browser.stopWatching = entry.page.watch(show, {
    scale: () => {
      let scale = 1;
      if (current()) for (const sink of sinks()) scale = Math.max(scale, scaleFor(sink));
      return scale;
    },
    show,
  });
}

/** A still view has no new compositor frame from which to learn about a denser display. */
export function restartBrowserWatch(
  browsers: ReadonlyMap<string, Browser>,
  watchers: ReadonlyMap<string, ReadonlySet<BrowserFrameSink>>,
  taskId: string,
  browser: Browser,
  start = true,
): void {
  browser.stopWatching?.();
  browser.stopWatching = undefined;
  if (start && watchers.has(taskId)) startBrowserWatch(browsers, watchers, taskId, browser);
}

export async function resizeBrowserPages(
  browser: Browser,
  size: HostBrowserViewport,
  before: () => void,
  after: () => void,
): Promise<void> {
  if (browser.size.width === size.width && browser.size.height === size.height) return;
  browser.size = size;
  before();
  await browser.current.page.releaseInput?.(true);
  await Promise.all(
    browser.pages.map(({ page }) => page.resize({ ...size }).catch(() => undefined)),
  );
  after();
}
