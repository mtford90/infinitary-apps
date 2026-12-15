import { describe, expect, it } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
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
      clean: "https://online.bank.example/statements",
    };
    expect(await asAView(() => handlers["inf:browser:give"]("b1", give))).toEqual(ONLY_HERE);
    expect(await asAView(() => handlers["inf:browser:give-recipients"]("b1"))).toEqual([]);
    expect(asked).toEqual([]);
    // The window on the computer that opened it reaches both.
    expect(await handlers["inf:browser:give"]("b1", give)).toEqual({ ok: true, taskId: "b1" });
    expect(await handlers["inf:browser:give-recipients"]("b1")).toHaveLength(1);
    expect(asked).toEqual(["give b1", "recipients b1"]);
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

it("keeps the first docked reply when two #928 Return requests overlap", async () => {
  const h = harness();
  const task = "t1";
  await h.browsers.forTask(task).navigate({ url: "http://localhost:5173/sign-up" });
  expect(await h.browsers.takeControl(task)).toEqual({ ok: true });
  const page = h.pages[0] as FakePage;
  const settling = deferred<void>();
  const moved = deferred<void>();
  page.settle = () => {
    settling.resolve();
    return moved.promise;
  };
  const writes: (string | null)[] = [];
  const handlers = browserViewHandlers(
    {
      browsers: h.browsers,
      supervisor: {
        cardActions: {
          holdReturnWords: (_task: string, words: string | null) => writes.push(words),
        },
      },
    } as unknown as CoreServices,
    "No task browsers here.",
  );
  const handle = { session: h.browsers.session, generation: 1 };
  const original = "I used my work email.";
  const accepted = handlers["inf:browser:return"](task, handle, { words: original });
  await settling.promise;
  expect(
    await asAView(() =>
      handlers["inf:browser:return"](task, handle, { words: "I used my personal email." }),
    ),
  ).toMatchObject({ ok: false });
  expect(writes).toEqual([original]);
  moved.resolve();
  expect(await accepted).toMatchObject({ ok: true });
  expect(h.returned).toHaveLength(1);
  expect(writes).toEqual([original]);
});
