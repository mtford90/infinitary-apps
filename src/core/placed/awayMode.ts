import { AWAY_RUNS } from "@shared/load";

/**
 * Away mode on the first mate's own computer (docs/heavy-runs.md, "Away
 * mode"): once turned on, its heavy-run line starts up to `AWAY_RUNS` runs
 * while nobody is at that computer, and the mode ends by itself the first time
 * someone is back after being away. Whether someone is there is the window
 * program's own reading (src/main/attendance.ts) through `heard`; with no such
 * reading, as with no window, the mode starts nothing more, since it could
 * never tell the person came back.
 *
 * It lives in memory: a restart ends it.
 */
export class AwayMode {
  #on = false;
  /** Whether nobody was at the computer at some point since the mode turned on. */
  #left = false;
  #here: boolean | undefined;

  constructor(
    private readonly options: {
      /** Each change of `startsAtOnce`, so the line can start what now fits. */
      changed: () => void;
      /** The mode ended by itself because someone came back. */
      ended: () => void;
    },
  ) {}

  on(): boolean {
    return this.#on;
  }

  /** The runs the line starts regardless of processor load: the lone-run rule's one outside the mode. */
  startsAtOnce(): number {
    return this.#on && this.#here === false ? AWAY_RUNS : 1;
  }

  set(on: boolean): void {
    if (on === this.#on) return;
    const was = this.startsAtOnce();
    this.#on = on;
    // Turned on from a phone, nobody is at the computer already: the next
    // touch there is the person coming back.
    this.#left = on && this.#here === false;
    if (this.startsAtOnce() !== was) this.options.changed();
  }

  /** Whether someone is at the computer, each time the window program's reading changes. */
  heard(here: boolean): void {
    if (here === this.#here) return;
    const was = this.startsAtOnce();
    this.#here = here;
    if (this.#on && !here) this.#left = true;
    else if (this.#on && this.#left) {
      this.#on = false;
      this.#left = false;
      this.options.ended();
    }
    if (this.startsAtOnce() !== was) this.options.changed();
  }
}
