import type { BeforeQuitEvent } from "../lifecycle";

export type LivePageLifetimeDeps = {
  /** How many live pages the window program keeps now. */
  live: () => number;
  /** Whether this quit ends the program for good: a restart, an update, a reset, a shutdown. */
  endsForGood: () => boolean;
  /** Every live page back to its hidden owner. */
  park: () => void;
  /** Hides each window the person sees; answers what brings them back. */
  hideWindows: () => () => void;
  /** Keeps the Dock icon hidden while held; letting go restores the person's own choice. */
  holdDock: (held: boolean) => void;
  quit: () => void;
};

/**
 * A window-only quit while live pages remain (docs/run.md, "Live pages
 * after a quit"): the person's quit takes the window and the Dock icon
 * away, and the window program stays, unseen, with the pages and its link
 * to the background. A launch while it waits brings the same window back;
 * its last page ending ends it. A quit that ends the program for good is
 * never held.
 */
export class LivePageLifetime {
  /** While it lingers: what brings the person's windows back. */
  private bringBack: (() => void) | null = null;

  constructor(private readonly deps: LivePageLifetimeDeps) {}

  /** Whether a quit is being held for live pages, which the program's own disposal leaves alone. */
  holdsQuit(): boolean {
    return this.bringBack !== null;
  }

  /** Runs before every other `before-quit` listener (it is prepended), so the decision is made first. */
  beforeQuit(event: BeforeQuitEvent): void {
    if (this.bringBack) {
      if (this.deps.endsForGood()) this.bringBack = null;
      else event.preventDefault();
      return;
    }
    if (this.deps.live() === 0 || this.deps.endsForGood()) return;
    event.preventDefault();
    this.deps.park();
    this.bringBack = this.deps.hideWindows();
    this.deps.holdDock(true);
  }

  /** Another launch, or the app activated, while it lingers: the same window again. */
  relaunched(): void {
    const bringBack = this.bringBack;
    if (!bringBack) return;
    this.bringBack = null;
    this.deps.holdDock(false);
    bringBack();
  }

  /** The last live page ended: a lingering program ends with it. */
  emptied(): void {
    if (!this.bringBack) return;
    this.bringBack = null;
    this.deps.quit();
  }
}
