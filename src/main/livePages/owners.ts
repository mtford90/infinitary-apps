import type { BrowserWindow } from "electron";

/** Hidden windows that keep a live page (./registry.ts); never the app's own (`appWindows`). */
const owners = new WeakSet<BrowserWindow>();

export function markLivePageOwner(win: BrowserWindow): void {
  owners.add(win);
}

export function isLivePageOwner(win: BrowserWindow): boolean {
  return owners.has(win);
}
