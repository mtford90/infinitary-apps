import { describe, expect, it } from "vitest";
import { heldReading, heldReads } from "../../../tests/helpers/heldPageReading";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type FakePage, harness, shownForm } from "../../../tests/helpers/taskBrowserStandIn";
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

  it("cannot give its page to a crewmate, nor list who could get it", async () => {
    const h = harness({ now: () => 1_000 });
    const asked: string[] = [];
    const browserGifts = {
      give: async (taskId: string) => {
        asked.push(`give ${taskId}`);
        return { ok: true, taskId };
      },
      recipients: (taskId: string) => {
        asked.push(`recipients ${taskId}`);
        return [{ taskId: "w1", key: "INF-1", title: "Track the parcels" }];
      },
    };
    const handlers = browserViewHandlers(
      { browsers: h.browsers, browserGifts } as unknown as CoreServices,
      "No task browsers here.",
    );
    const opened = await h.browsers.launch("b1");
    if (!opened.ok) throw new Error(opened.text);
    const give = {
      handle: opened.handle,
      site: "online.bank.example",
      words: "Download this month's statement.",
      to: { kind: "new" as const },
    };
    expect(await asAView(() => handlers["inf:browser:give"]("b1", give))).toEqual(ONLY_HERE);
    expect(await asAView(() => handlers["inf:browser:give-recipients"]("b1"))).toEqual([]);
    expect(asked).toEqual([]);
    // The window on the computer that opened it reaches both.
    expect(await handlers["inf:browser:give"]("b1", give)).toEqual({ ok: true, taskId: "b1" });
    expect(await handlers["inf:browser:give-recipients"]("b1")).toHaveLength(1);
    expect(asked).toEqual(["give b1", "recipients b1"]);
  });

  it("cannot read the own title or address of a page the captain gave to a crewmate", async () => {
    const asked: string[] = [];
    const own = {
      page: 1,
      title: "Statement for Robin Ash",
      url: "https://online.bank.example/statements?account=4471",
    };
    const browsers = {
      ownTitle: (taskId: string) => {
        asked.push(taskId);
        return own;
      },
    };
    const handlers = browserViewHandlers(
      { browsers } as unknown as CoreServices,
      "No task browsers here.",
    );
    expect(await asAView(() => handlers["inf:browser:own-title"]("b1"))).toBeNull();
    expect(asked).toEqual([]);
    expect(await handlers["inf:browser:own-title"]("b1")).toEqual(own);
  });

  it("gets nothing of its page from Point at in a view, where a crewmate's page still answers", async () => {
    const signIns = new WebSignIns(scratchDir("infinitary-web-sign-ins-"), () => 1_000);
    const h = harness({ signIns, now: () => 1_000 });
    const handlers = browserViewHandlers(
      { browsers: h.browsers } as unknown as CoreServices,
      "No task browsers here.",
    );
    // Both pages read their parts as installed Chrome read a sign-up page, so only whose
    // browser it is tells them apart.
    const reading = heldReading();
    const at = reading.hits.send?.at ?? { x: 0, y: 0 };
    await h.browsers.forTask("t1").navigate({ url: "http://localhost:5173/sign-up" });
    expect(await h.browsers.launch("b1")).toMatchObject({ ok: true });
    expect(
      await h.browsers.captainInput("b1", { kind: "open", url: "https://online.bank.example/" }),
    ).toEqual({ ok: true });
    for (const page of h.pages as FakePage[]) {
      page.nodeList = shownForm(page);
      Object.assign(page, heldReads(reading));
    }

    const crewmates = await asAView(() => handlers["inf:browser:places"]("t1"));
    if (!crewmates.ok || !crewmates.document)
      throw new Error("the crewmate's page offers no parts");
    const document = crewmates.document;
    expect(
      await asAView(() => handlers["inf:browser:element"]("t1", { at, document })),
    ).toMatchObject({ ok: true, label: "button#send" });

    expect(await asAView(() => handlers["inf:browser:places"]("b1"))).toEqual({ ok: false });
    expect(await asAView(() => handlers["inf:browser:element"]("b1", { at, document }))).toEqual({
      ok: false,
    });
  });
});
