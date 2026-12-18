import { WORKING_REST_TITLES } from "@infinitary/ui";
import type { NowRow, WorkingSection } from "./rows";

/** A rest's sub-line in Working, above the trees that rest that way. */
export function RestSubline({ rest }: { rest: WorkingSection }) {
  return (
    <div data-now-subline={rest} className="subline">
      {WORKING_REST_TITLES[rest]}
    </div>
  );
}

/** Each rest's first row, which its sub-line goes above (`rowsOf` lists a rest's rows together). */
export function restStartsOf(rows: readonly NowRow[]): ReadonlyMap<string, WorkingSection> {
  const starts = new Map<string, WorkingSection>();
  let last: WorkingSection | undefined;
  for (const row of rows) {
    if (row.rest && row.rest !== last) starts.set(row.task.id, row.rest);
    last = row.rest;
  }
  return starts;
}
