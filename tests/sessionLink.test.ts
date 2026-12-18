import { expect, it, vi } from "vitest";
import { isAllowedCardLinkUrl, isAllowedOpenExternalUrl } from "../src/core/openExternal";
import { openFrameLink } from "../src/renderer/src/plugins/frames/frameLink";

// SCR-940 part 2: a saved-host join is an explicit card press, not a grant
// to open arbitrary commands, pair a server or use Rex for an app URL.
it("only opens a pressed Rex session link through both card gates", () => {
  const id = "e28134f7-1afc-4a53-a8ba-cc214c25e399";
  const link = `rex://session?session_id=session%3A${id}&instance_id=91b9d26b-8eb2-423a-84c4-42529de6740b`;
  const open = vi.fn(async () => ({ ok: true }));
  const steps = {
    admitted: () => true,
    whenFocused: (then: () => void) => then(),
    focusedOn: () => "card",
    open,
  };
  openFrameLink(link, steps);
  expect(open).not.toHaveBeenCalled();
  const press = { ...steps, trusted: () => [] };
  for (const other of [
    link.replace("session?", "pair?"),
    `${link}&command=date`,
    link.replace(id, "build"),
    `${link}#tab`,
    link.replace("session?", "user@session?"),
  ]) {
    openFrameLink(other, press);
    expect(isAllowedCardLinkUrl(other, [])).toBe(false);
  }
  expect(open).not.toHaveBeenCalled();
  openFrameLink(link, press);
  expect(open).toHaveBeenCalledWith(link);
  expect(isAllowedCardLinkUrl(link, [])).toBe(true);
  expect(isAllowedOpenExternalUrl(link)).toBe(false);
});
