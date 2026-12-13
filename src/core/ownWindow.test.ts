import type { LivePageProgramOrder } from "@shared/livePageProgram";
import { OWN_WINDOW_WORDS, type OwnWindowAsked } from "@shared/ownWindow";
import { describe, expect, it, vi } from "vitest";
import type { BrowserViewer } from "./browser/browserViews";
import { OwnWindow } from "./ownWindow";

// INF-3660's plan, the rule the captain approved: a first mate a command started keeps the
// settings, and only this computer's window touches the desktop (docs/run.md, "The window
// opened beside it").
describe("this computer's window, as a first mate a command started asks it", () => {
  function connection(changes?: readonly string[]) {
    const gone: (() => void)[] = [];
    const viewer: BrowserViewer = {
      show: () => {},
      onGone: (listener) => gone.push(listener),
      ...(changes ? { changes } : {}),
    };
    return {
      viewer,
      drop: () => {
        for (const listener of gone.splice(0)) listener();
      },
    };
  }

  function firstMate() {
    const sent: OwnWindowAsked[] = [];
    return { sent, own: new OwnWindow((asked) => sent.push(asked)) };
  }

  it("says plainly that no window is open to ask", async () => {
    const { own, sent } = firstMate();
    expect(own.open()).toBe(false);
    await expect(own.ask({ kind: "start-at-login" })).rejects.toThrow(OWN_WINDOW_WORDS.noWindow);
    expect(sent).toEqual([]);
  });

  it("asks the window that said it is open, and hears its answer", async () => {
    const { own, sent } = firstMate();
    own.here(connection().viewer);
    expect(own.open()).toBe(true);
    const asked = own.ask({ kind: "start-at-login", set: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.ask).toEqual({ kind: "start-at-login", set: true });
    // An answer to nothing asked, or of another kind, changes nothing.
    own.answer("nobody", { kind: "start-at-login", enabled: false });
    own.answer(sent[0]?.id ?? "", { kind: "choose-files", paths: [] });
    own.answer(sent[0]?.id ?? "", { kind: "start-at-login", enabled: true });
    await expect(asked).resolves.toEqual({ kind: "start-at-login", enabled: true });
  });

  it("passes on what the window could not do, in the window's words", async () => {
    const { own, sent } = firstMate();
    own.here(connection().viewer);
    const asked = own.ask({ kind: "choose-files", multiple: false });
    own.answer(sent[0]?.id ?? "", { kind: "failed", message: "The picker could not open." });
    await expect(asked).rejects.toThrow("The picker could not open.");
  });

  it("forgets a window whose connection dropped, and ends what it was asked", async () => {
    const { own } = firstMate();
    const window = connection();
    own.here(window.viewer);
    const asked = own.ask({ kind: "choose-files", multiple: true });
    window.drop();
    await expect(asked).rejects.toThrow(OWN_WINDOW_WORDS.windowLeft);
    expect(own.open()).toBe(false);
    // The window opened again is asked on its new connection; the old one's drop is old news.
    const again = connection();
    own.here(again.viewer);
    window.drop();
    expect(own.open()).toBe(true);
  });

  // INFI-68 part 2 keeps the browser generation and its relay on the one local program connection.
  it("holds a page offer to the current compatible window, and retires its lease when replaced", async () => {
    const { own } = firstMate();
    const orders: LivePageProgramOrder[] = [];
    const program = (changes: readonly string[]) => {
      const door = connection(changes);
      return {
        ...door,
        viewer: {
          ...door.viewer,
          orderLivePage: (order: LivePageProgramOrder) => orders.push(order) > 0,
        },
      };
    };
    own.here(program([]).viewer);
    expect(own.livePageProgram()).toBeNull();
    const home = program(["window-task-page-program"]);
    own.here(home.viewer);
    const peer = own.livePageProgram();
    if (!peer) throw new Error("The compatible window did not take page orders");
    const open = {
      kind: "open",
      browser: "726579b5-668d-4b56-bf80-e34c4f9a2156",
      generation: "5b25235a-d60a-44ca-a402-a0e511a42ee1",
      viewport: { width: 1280, height: 800 },
      proxy: { host: "127.0.0.1", port: 49152, username: "fixture", password: "fixture" },
    } as const;
    const address = "https://example.com/travel";
    const guest = "23003f78-e491-46bc-ab62-bc945b652022";
    const offered = vi.fn();
    const guestNotice = vi.fn();
    const rootNotice = vi.fn();
    const answer = peer.open(
      open,
      (request) => request.url === address,
      rootNotice,
      (generation) => (generation === guest ? { offered, notice: guestNotice } : undefined),
    );
    const binding = { browser: open.browser, generation: open.generation };
    const endpoint = `ws://127.0.0.1:49153/${"c".repeat(64)}/${open.generation}`;
    own.livePageReply(connection().viewer, { ...binding, kind: "refused" });
    own.livePageReply(home.viewer, { ...binding, kind: "opened", endpoint });
    await expect(answer).resolves.toBe(endpoint);
    const navigation = {
      ...binding,
      kind: "notice",
      notice: { kind: "navigated", url: address, title: "Travel", newDocument: true },
    } as const;
    own.livePageReply(home.viewer, { ...navigation, generation: guest });
    own.livePageReply(connection().viewer, navigation);
    expect(rootNotice).not.toHaveBeenCalled();
    own.livePageReply(home.viewer, navigation);
    expect(rootNotice).toHaveBeenCalledExactlyOnceWith(navigation.notice);
    const request = {
      ...binding,
      kind: "request",
      request: { url: address, topLevel: true },
    } as const;
    expect(own.livePageReply(home.viewer, request)).toBe(true);
    expect(own.livePageReply(connection().viewer, request)).not.toBe(true);
    expect(own.livePageReply(home.viewer, { ...request, browser: "another-browser" })).toBe(false);
    const load = peer.effect(open.browser, open.generation, { kind: "load", url: address });
    const command = orders.at(-1);
    if (command?.kind !== "effect") throw new Error("Expected a load for the live page");
    const completion = { ...binding, kind: "effect-result", call: command.call } as const;
    own.livePageReply(home.viewer, {
      ...completion,
      generation: "54d2daaa-79c4-41c6-b66b-780db225f848",
      result: { ok: false, code: "stale" },
    });
    own.livePageReply(home.viewer, { ...completion, result: { ok: true, status: 201 } });
    await expect(load).resolves.toEqual({ ok: true, status: 201 });
    expect(
      own.livePageReply(home.viewer, { ...binding, kind: "popup", child: guest, url: address }),
    ).toBe(true);
    const guestBinding = { browser: open.browser, generation: guest };
    await expect(peer.effect(open.browser, guest, { kind: "reload" })).rejects.toThrow(
      "lease is unavailable",
    );
    expect(own.livePageReply(home.viewer, { ...request, ...guestBinding })).toBe(true);
    peer.close(open.browser, guest);
    own.livePageReply(home.viewer, { ...guestBinding, kind: "opened", endpoint });
    expect(offered).not.toHaveBeenCalled();
    expect(own.livePageReply(home.viewer, { ...request, ...guestBinding })).toBe(false);
    expect(
      own.livePageReply(home.viewer, { ...binding, kind: "popup", child: guest, url: address }),
    ).toBe(true);
    const next = { ...open, generation: "54d2daaa-79c4-41c6-b66b-780db225f848" };
    const waiting = peer.open(next, () => false);
    const unsettled = peer.effect(open.browser, open.generation, { kind: "reload" });
    const lastOrder = orders.at(-1);
    own.here(program([]).viewer);
    expect(own.livePageProgram()).toBeNull();
    expect(own.livePageReply(home.viewer, request)).not.toBe(true);
    own.livePageReply(home.viewer, {
      ...navigation,
      notice: { ...navigation.notice, url: "https://example.com/old" },
    });
    expect(rootNotice).toHaveBeenCalledExactlyOnceWith(navigation.notice);
    await expect(waiting).rejects.toThrow("did not offer a page");
    await expect(unsettled).rejects.toThrow("did not answer");
    expect(peer.signal.aborted).toBe(true);
    peer.close(open.browser, open.generation);
    expect(orders).toEqual([
      open,
      command,
      { ...guestBinding, kind: "close" },
      next,
      lastOrder,
      { ...binding, kind: "close" },
      { browser: next.browser, generation: next.generation, kind: "close" },
    ]);
  });

  // Outside issue #654: beside a command the first mate's program draws no
  // panel, so a crewmate's capture_panel is the window's to take.
  describe("a panel's picture", () => {
    const panel = { panelId: "tokyo-clock", theme: "dark" } as const;

    it("finds no window when none is open, and asks nobody", async () => {
      const { own, sent } = firstMate();
      await expect(own.capturePanel(panel)).resolves.toBe("no-window");
      expect(sent).toEqual([]);
    });

    it("refuses in plain words a window from before the ask, which would never answer it", async () => {
      const { own, sent } = firstMate();
      own.here(connection(["message-picture-sets"]).viewer);
      await expect(own.capturePanel(panel)).rejects.toThrow(
        "Infinitary's window on this computer is older than its first mate and cannot photograph a panel; quit Infinitary and open it again",
      );
      expect(sent).toEqual([]);
    });

    it("asks the window for the picture and reads its PNG back", async () => {
      const { own, sent } = firstMate();
      own.here(connection(["window-panel-capture"]).viewer);
      const png = Buffer.from("89504e470d0a1a0a", "hex");
      const asked = own.capturePanel(panel);
      expect(sent[0]?.ask).toEqual({
        kind: "capture-panel",
        panelId: "tokyo-clock",
        theme: "dark",
      });
      own.answer(sent[0]?.id ?? "", {
        kind: "capture-panel",
        picture: { png: png.toString("base64"), width: 300, height: 120 },
      });
      await expect(asked).resolves.toEqual({ png, width: 300, height: 120 });
    });

    it("hears from the window that it draws no such panel, or has no window of its own", async () => {
      const { own, sent } = firstMate();
      own.here(connection(["window-panel-capture"]).viewer);
      const none = own.capturePanel(panel);
      own.answer(sent[0]?.id ?? "", { kind: "capture-panel", picture: "no-panel" });
      await expect(none).resolves.toBeNull();
      const closed = own.capturePanel(panel);
      own.answer(sent[1]?.id ?? "", { kind: "capture-panel", picture: "no-window" });
      await expect(closed).resolves.toBe("no-window");
    });
  });
});
