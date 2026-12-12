import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type CardNote, EMPTY_NOTE, pointedAtLines } from "./cardNotes";

// The phone's Browser view words its notes for the first mate itself (docs/ios.md, "A task's page on the phone"), so
// the lines the computer gives them are one fixture the phone's kit test replays too.
const fixture = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "../../ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/PageNoteLines.json",
    ),
    "utf8",
  ),
) as { emptyNote: string; notes: CardNote[]; lines: string[] };

describe("the first mate's lines for notes on a task's page", () => {
  it("name each page note with no mark or box, as the phone words them", () => {
    expect(EMPTY_NOTE).toBe(fixture.emptyNote);
    expect(pointedAtLines(fixture.notes, { pictures: false })).toEqual(fixture.lines);
  });
});
