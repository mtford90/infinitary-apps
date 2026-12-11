/**
 * Whether this program's coming quit ends it for good - a restart, an
 * update's install, a reset, the computer shutting down - rather than a
 * person quitting its window, which live pages may outlast
 * (./livePages/lifetime.ts). Each path that ends the program for good marks
 * it before it quits; nothing clears the mark.
 */
let ending: string | null = null;

export function endForGood(why: string): void {
  ending ??= why;
}

export function endsForGood(): boolean {
  return ending !== null;
}
