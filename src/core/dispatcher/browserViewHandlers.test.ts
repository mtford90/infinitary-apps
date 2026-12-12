import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { harness } from "../../../tests/helpers/taskBrowserStandIn";
import { asAView } from "../askedFromAView";
import { WebSignIns } from "../browser/webSignIns";
import type { CoreServices } from "../coreServices";
import { browserViewHandlers } from "./browserViewHandlers";

/**
 * A browser the captain opened is the window's on the computer that opened
 * it (docs/task-browser.md, "A browser you open"). The captain's approved
 * plan: no paired viewer reads or drives the private page.
 */

const ONLY_HERE = {
  ok: false,
  text: "Only the window on the computer that opened this browser can use it.",
};

describe("a paired view reaches nothing of a browser the captain opened", () => {
  it("is refused from the moment the launch starts until after the browser ends", async () => {
    const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
    const h = harness({ signIns, now: () => 1_000 });
    const handlers = browserViewHandlers(
      { browsers: h.browsers } as unknown as CoreServices,
      "No task browsers here.",
    );
    const open = { kind: "open" as const, url: "https://online.bank.example/" };
    const starting = h.browsers.launch("b1");
    expect(await asAView(() => handlers["inf:browser:input"]("b1", open))).toEqual(ONLY_HERE);
    expect(await starting).toMatchObject({ ok: true });
    expect(await asAView(() => handlers["inf:browser:stop"]("b1"))).toEqual(ONLY_HERE);
    expect(h.browsers.isOpen("b1")).toBe(true);
    expect(h.browsers.stopByCaptain("b1")).toEqual({ ok: true });
    await expect.poll(() => h.ended).toEqual(["b1"]);
    expect(await asAView(() => handlers["inf:browser:reopen"]("b1"))).toEqual(ONLY_HERE);
    expect(h.pages).toHaveLength(1);
  });
});
