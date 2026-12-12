# A page the captain tries, with its door in control

From INFI-94, part 1 of INFI-93's approved plan (captain choice "Start the plan" on INFI-90's card, which asked for an embedded browser beside an open thread to pass feedback through, and for design loops to run the same way).

- Home: `browser_button`'s description and the new `browser_control` parameter on a crewmate's `emit_card` (`src/core/pi/cardTool.ts`), and the crewmate's browser line (`crewmateBrowserLine`, `src/core/pi/piResources.ts`).
- Change: the browser line and the button's description each gain one sentence asking a crewmate that wants the captain to try or pick in a page it built to keep that page reachable with `open --start` and give its card a browser button beside its pictures.
  `browser_control: true`, only beside `browser_button`, makes that button open the browser with the captain in control, a stopped browser opening again in control; the host refuses it without a button and leaves it out beside `browser_page` or `browser_handoff`, which already hand control over.
- The first sentence of the browser line, the captain's approved wording on FI3-1429, stays as it was; the new sentence follows it.
- Fixed context cost: about 45 tokens on a crewmate whose task has a browser (the line's sentence and the button's sentence), and about 60 for the new parameter's description; none for the first mate, whose `emit_card` has no browser button.
