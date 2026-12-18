/**
 * A request may name a commit or a branch, but a checkout can hold the
 * branch only as `origin/<name>`. Refuse unreadable comparisons: treating
 * one as an empty diff would skip the edited journeys' extra rounds.
 */
export function comparisonBase(base: string, resolves: (ref: string) => boolean): string {
  if (resolves(base)) return base;
  const remote = `origin/${base}`;
  if (!base.startsWith("origin/") && resolves(remote)) return remote;
  throw new Error(`The comparison base ${base} names no commit in this checkout, nor does ${remote}; request a branch where the project lives or a commit.`);
}
