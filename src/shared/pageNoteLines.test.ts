import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type CardNote, cardNoteSchema, EMPTY_NOTE, pointedAtLines } from "./cardNotes";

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
) as {
  emptyNote: string;
  limits: { url: number; title: number; excerpt: number; comment: number };
  notes: CardNote[];
  lines: string[];
};

describe("the first mate's lines for notes on a task's page", () => {
  it("name each page note with no mark or box, as the phone words them", () => {
    expect(EMPTY_NOTE).toBe(fixture.emptyNote);
    expect(pointedAtLines(fixture.notes, { pictures: false })).toEqual(fixture.lines);
  });
});

// The phone cuts a page note's words to these limits before it sends one (docs/ios.md, "A task's page on the phone"),
// since one field past its limit refuses the whole reply; its kit test reads the same numbers.
describe("the computer's limits on a page note's words", () => {
  const note = fixture.notes[0] as CardNote & { page: NonNullable<CardNote["page"]> };
  const withField = (field: keyof typeof fixture.limits, words: string): unknown =>
    field === "url" || field === "title"
      ? { ...note, page: { ...note.page, [field]: words } }
      : { ...note, [field]: words };
  it.each(["url", "title", "excerpt", "comment"] as const)(
    "takes a %s at its limit and refuses one past it",
    (field) => {
      const limit = fixture.limits[field];
      expect(cardNoteSchema.safeParse(withField(field, "a".repeat(limit))).success).toBe(true);
      expect(cardNoteSchema.safeParse(withField(field, "a".repeat(limit + 1))).success).toBe(false);
      // The schema counts code points: an emoji is one, though it is two UTF-16 units.
      expect(cardNoteSchema.safeParse(withField(field, "😀".repeat(limit))).success).toBe(true);
      expect(cardNoteSchema.safeParse(withField(field, "😀".repeat(limit + 1))).success).toBe(
        false,
      );
    },
  );
});
