import { request } from "node:http";
import { connect as connectTcp } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import {
  type PageRelay,
  type PageRelayOptions,
  type RelayTarget,
  relayKey,
  startPageRelay,
} from "./pageRelay";

// Intent: INFI-68's plan for the window's live pages - the relay binds to loopback only, is
// private to the paired programs through an unlogged per-browser key, admits one client, refuses
// what the page protocol never sends, has a bounded lifecycle, and ends with its client. A page's
// debugger outlives its relay's close by a moment, so nothing a client sends once a close began,
// from either side, may reach it; and the relay runs in the window's own program, so no refused
// socket may hold its end or stop that program.

type Sent = { method: string; params: Record<string, unknown>; sessionId?: string };

/**
 * The page's debugger as the relay sees it: answers each command with its own method and
 * whatever `extra` it is given, but never answers `Runtime.awaitPromise`, and sends events on
 * demand.
 */
function pageDebugger(extra: Record<string, unknown> = {}) {
  const sent: Sent[] = [];
  let hear: ((method: string, params: unknown, sessionId?: string) => void) | null = null;
  const target: RelayTarget = {
    send: (method, params, sessionId) => {
      sent.push({ method, params, ...(sessionId ? { sessionId } : {}) });
      if (method === "Runtime.awaitPromise") return new Promise(() => undefined);
      return Promise.resolve({ answered: method, ...extra });
    },
    listen: (onEvent) => {
      hear = onEvent;
      return () => {
        hear = null;
      };
    },
  };
  return {
    target,
    sent,
    event: (method: string, params: unknown, sessionId?: string) =>
      hear?.(method, params, sessionId),
    listening: () => hear !== null,
  };
}

const relays: PageRelay[] = [];
afterEach(async () => {
  await Promise.all(relays.splice(0).map((relay) => relay.close()));
});

async function relayFor(
  page: ReturnType<typeof pageDebugger>,
  options: Partial<PageRelayOptions> = {},
) {
  let gone = 0;
  const refusals: string[] = [];
  const relay = await startPageRelay({
    target: page.target,
    key: relayKey(),
    page: "page-1",
    onClientGone: () => {
      gone++;
    },
    onRefused: (refusal) => refusals.push(`${refusal.status} ${refusal.why}`),
    ...options,
  });
  relays.push(relay);
  return { relay, gone: () => gone, refusals };
}

function connect(url: string, headers: Record<string, string> = {}): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => resolve(ws));
    ws.once("unexpected-response", (_request, response) =>
      reject(new Error(`refused ${response.statusCode}`)),
    );
    ws.once("error", reject);
  });
}

/** The relay's next frame for `ws`, parsed. */
function next(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve) => ws.once("message", (data) => resolve(JSON.parse(String(data)))));
}

async function ask(ws: WebSocket, command: Record<string, unknown>) {
  const answer = next(ws);
  ws.send(JSON.stringify(command));
  return answer;
}

it("forwards a page protocol command to the page and its answer and events back to its one client", async () => {
  const page = pageDebugger();
  const { relay } = await relayFor(page);
  const ws = await connect(relay.endpoint);

  expect(
    await ask(ws, { id: 1, method: "Runtime.evaluate", params: { expression: "1+1" } }),
  ).toEqual({ id: 1, result: { answered: "Runtime.evaluate" } });
  expect(page.sent).toEqual([{ method: "Runtime.evaluate", params: { expression: "1+1" } }]);

  const event = next(ws);
  page.event("Page.screencastFrame", { sessionId: 7 });
  expect(await event).toEqual({ method: "Page.screencastFrame", params: { sessionId: 7 } });
  ws.close();
});

it("refuses any client without the key, with an Origin, through another host name, or after the first", async () => {
  const page = pageDebugger();
  const { relay, refusals } = await relayFor(page);
  const base = `ws://127.0.0.1:${relay.port}`;

  await expect(connect(`${base}/not-the-key/page-1`)).rejects.toThrow("refused 404");
  await expect(connect(`${base}/`)).rejects.toThrow("refused 404");
  await expect(connect(relay.endpoint, { Origin: "https://example.com" })).rejects.toThrow(
    "refused 403",
  );
  await expect(connect(relay.endpoint, { Host: `rebound.example:${relay.port}` })).rejects.toThrow(
    "refused 403",
  );
  const first = await connect(relay.endpoint);
  await expect(connect(relay.endpoint)).rejects.toThrow("refused 409");
  expect(refusals).toEqual(["404 key", "404 key", "403 origin", "403 host", "409 taken"]);
  expect(relay.endpoint).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}\/page-1$/);

  // A plain HTTP request reaches nothing either.
  const status = await new Promise<number | undefined>((resolve) => {
    request(relay.endpoint.replace("ws:", "http:"), (response) =>
      resolve(response.statusCode),
    ).end();
  });
  expect(status).toBe(404);
  first.close();
});

it("never forwards a command the page protocol does not send, nor one for a target the page never attached", async () => {
  const page = pageDebugger();
  const { relay } = await relayFor(page);
  const ws = await connect(relay.endpoint);

  for (const method of ["Target.createTarget", "Browser.close", "Page.navigate", "Fetch.enable"])
    expect(await ask(ws, { id: 2, method, params: {} })).toEqual({
      id: 2,
      error: { code: -32000, message: `refused: ${method}` },
    });
  expect(await ask(ws, { id: 3, method: "Runtime.evaluate", sessionId: "frame-1" })).toEqual({
    id: 3,
    error: { code: -32000, message: "refused: unknown session" },
  });
  expect(
    await ask(ws, { id: 4, method: "Target.setAutoAttach", params: { flatten: false } }),
  ).toEqual({
    id: 4,
    error: { code: -32000, message: "refused: Target.setAutoAttach needs flatten" },
  });
  expect(page.sent).toEqual([]);

  // A frame the page attached may be driven until it detaches.
  const attached = next(ws);
  page.event("Target.attachedToTarget", {
    sessionId: "frame-1",
    targetInfo: { type: "iframe", targetId: "F1" },
  });
  await attached;
  expect(await ask(ws, { id: 5, method: "Runtime.evaluate", sessionId: "frame-1" })).toEqual({
    id: 5,
    result: { answered: "Runtime.evaluate" },
  });
  const detached = next(ws);
  page.event("Target.detachedFromTarget", { sessionId: "frame-1" });
  await detached;
  expect(await ask(ws, { id: 6, method: "Runtime.evaluate", sessionId: "frame-1" })).toEqual({
    id: 6,
    error: { code: -32000, message: "refused: unknown session" },
  });
  expect(page.sent).toEqual([{ method: "Runtime.evaluate", params: {}, sessionId: "frame-1" }]);
  ws.close();
});

it("ends with its client: the page hears it once, stops being listened to, and the port admits no one", async () => {
  const page = pageDebugger();
  const { relay, gone } = await relayFor(page);
  const ws = await connect(relay.endpoint);
  expect(page.listening()).toBe(true);

  ws.close();
  await relay.closed;

  expect(gone()).toBe(1);
  expect(page.listening()).toBe(false);
  await expect(connect(relay.endpoint)).rejects.toThrow("ECONNREFUSED");
});

it("ends a client that sends anything but a command", async () => {
  const page = pageDebugger();
  const { relay, gone } = await relayFor(page);
  const ws = await connect(relay.endpoint);
  const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));

  ws.send("not a command");

  expect(await closed).toBe(1008);
  await relay.closed;
  expect(gone()).toBe(1);
});

it("closes when no client comes in time", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const page = pageDebugger();
    const late = await relayFor(page);
    vi.advanceTimersByTime(30_000);
    await late.relay.closed;
    expect(late.gone()).toBe(1);
    await expect(connect(late.relay.endpoint)).rejects.toThrow("ECONNREFUSED");
  } finally {
    vi.useRealTimers();
  }
});

it("does not take its owner's own close for its client leaving", async () => {
  const page = pageDebugger();
  const owned = await relayFor(page);
  const ws = await connect(owned.relay.endpoint);
  const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
  await owned.relay.close();
  await closed;
  expect(owned.gone()).toBe(0);
});

it("shares one key across a browser's pages and admits each client only at its own page", async () => {
  const key = relayKey();
  const first = await relayFor(pageDebugger(), { key, page: "a" });
  const second = await relayFor(pageDebugger(), { key, page: "b" });
  const firstPath = new URL(first.relay.endpoint).pathname;
  const secondPath = new URL(second.relay.endpoint).pathname;
  expect(firstPath.split("/")[1]).toBe(key);
  expect(secondPath.split("/")[1]).toBe(key);

  await expect(connect(`ws://127.0.0.1:${second.relay.port}${firstPath}`)).rejects.toThrow(
    "refused 404",
  );
  const ws = await connect(second.relay.endpoint);
  ws.close();
});

it("lets another target the page attached only run or detach, through the session it came through, and forgets a detached frame's children", async () => {
  const page = pageDebugger();
  const { relay } = await relayFor(page);
  const ws = await connect(relay.endpoint);
  const attach = async (sessionId: string, type: string, through?: string) => {
    const heard = next(ws);
    page.event(
      "Target.attachedToTarget",
      { sessionId, targetInfo: { type, targetId: sessionId } },
      through,
    );
    await heard;
  };
  await attach("frame-1", "iframe");
  await attach("worker-1", "worker", "frame-1");
  await attach("frame-2", "iframe", "frame-1");

  expect(await ask(ws, { id: 1, method: "Runtime.evaluate", sessionId: "worker-1" })).toEqual({
    id: 1,
    error: {
      code: -32000,
      message: "refused: only a frame is driven; another target is let run or detached",
    },
  });
  expect(
    await ask(ws, { id: 2, method: "Runtime.runIfWaitingForDebugger", sessionId: "worker-1" }),
  ).toEqual({ id: 2, result: { answered: "Runtime.runIfWaitingForDebugger" } });
  // Detached only through the session it came through.
  expect(
    await ask(ws, { id: 3, method: "Target.detachFromTarget", params: { sessionId: "worker-1" } }),
  ).toEqual({ id: 3, error: { code: -32000, message: "refused: unknown session" } });
  expect(
    await ask(ws, {
      id: 4,
      method: "Target.detachFromTarget",
      params: { sessionId: "worker-1" },
      sessionId: "frame-1",
    }),
  ).toEqual({ id: 4, result: { answered: "Target.detachFromTarget" } });

  // A frame that detaches takes the targets attached through it along.
  const detached = next(ws);
  page.event("Target.detachedFromTarget", { sessionId: "frame-1" });
  await detached;
  for (const sessionId of ["frame-1", "frame-2", "worker-1"])
    expect(await ask(ws, { id: 5, method: "Runtime.evaluate", sessionId })).toEqual({
      id: 5,
      error: { code: -32000, message: "refused: unknown session" },
    });
  ws.close();
});

it("answers each command still waiting when its owner ends it, then closes its client", async () => {
  const page = pageDebugger();
  const { relay } = await relayFor(page);
  const ws = await connect(relay.endpoint);
  const answered = next(ws);
  const closed = new Promise<number>((resolve) => ws.once("close", (code) => resolve(code)));
  ws.send(JSON.stringify({ id: 9, method: "Runtime.awaitPromise", params: {} }));
  await vi.waitFor(() =>
    expect(page.sent.map((each) => each.method)).toEqual(["Runtime.awaitPromise"]),
  );

  await relay.close();

  expect(await answered).toEqual({
    id: 9,
    error: { code: -32000, message: "refused: the page's relay ended" },
  });
  expect(await closed).toBe(1001);
});

/** An upgrade to the relay's own path whose handshake ws refuses: it has no Sec-WebSocket-Key. */
function brokenHandshake(relay: PageRelay): Promise<string> {
  const { port, pathname } = new URL(relay.endpoint);
  return new Promise((resolve, reject) => {
    const socket = connectTcp(Number(port), "127.0.0.1", () =>
      socket.write(
        `GET ${pathname} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      ),
    );
    let said = "";
    socket.on("data", (data) => {
      said += String(data);
    });
    socket.on("close", () => resolve(said.split("\r\n")[0] ?? ""));
    socket.on("error", reject);
  });
}

it("takes no seat for a handshake that fails, so its client still gets in", async () => {
  const page = pageDebugger();
  const { relay } = await relayFor(page);

  expect(await brokenHandshake(relay)).toBe("HTTP/1.1 400 Bad Request");

  const ws = await connect(relay.endpoint);
  ws.close();
});

it("still closes when a handshake failed and no client came in time", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const page = pageDebugger();
    const late = await relayFor(page);
    expect(await brokenHandshake(late.relay)).toBe("HTTP/1.1 400 Bad Request");
    vi.advanceTimersByTime(30_000);
    await late.relay.closed;
    expect(late.gone()).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

/**
 * A client that completes its handshake at the relay's own path, then never
 * reads again, or, when it `reads`, reads everything and never answers.
 */
function stalledClient(
  relay: PageRelay,
  reads = false,
): Promise<{
  closed: Promise<void>;
  send: (command: Record<string, unknown>) => void;
  /** Sends these frames in one write, so the relay reads them together. */
  sendAll: (...frames: unknown[]) => void;
  destroy: () => void;
}> {
  const { port, pathname } = new URL(relay.endpoint);
  return new Promise((resolve, reject) => {
    const socket = connectTcp(Number(port), "127.0.0.1", () =>
      socket.write(
        `GET ${pathname} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 7).toString("base64")}\r\n\r\n`,
      ),
    );
    const closed = new Promise<void>((done) => socket.once("close", () => done()));
    socket.once("data", (data) => {
      if (!String(data).startsWith("HTTP/1.1 101")) reject(new Error(String(data)));
      if (reads) socket.on("data", () => undefined);
      else socket.pause();
      resolve({
        closed,
        send: (command) => socket.write(clientFrame(command)),
        sendAll: (...frames) => socket.write(Buffer.concat(frames.map(clientFrame))),
        destroy: () => socket.destroy(),
      });
    });
    socket.on("error", () => undefined);
  });
}

/** A client's text frame holding `message`, masked as a client's must be; under 64 KiB. */
function clientFrame(message: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(message));
  const mask = Buffer.from([1, 2, 3, 4]);
  const length =
    payload.length < 126
      ? Buffer.from([0x80 | payload.length])
      : Buffer.from([0x80 | 126, payload.length >> 8, payload.length & 0xff]);
  const masked = payload.map((byte, at) => byte ^ (mask[at % 4] ?? 0));
  return Buffer.concat([Buffer.from([0x81]), length, mask, masked]);
}

it("cuts a client that stops reading once what waits for it passes the bound, though each answer and event fits", async () => {
  // Each answer and event is a quarter of the bound: only what builds up behind the stalled
  // reader, once the computer's own socket buffers are full, can pass it.
  const quarter = "x".repeat(16 * 1024);
  const page = pageDebugger({ data: quarter });
  const { relay, gone } = await relayFor(page, { maxBufferedBytes: 64 * 1024 });
  const client = await stalledClient(relay);
  // An answer is among what waits from the start: the computer hands the relay its client's
  // frames on its own schedule, and under load the events alone could pass the bound first.
  client.send({ id: 0, method: "Page.captureScreenshot", params: {} });
  await vi.waitFor(() => expect(page.sent).toHaveLength(1));
  for (let sent = 1; sent < 8_000 && gone() === 0; sent++) {
    if (sent % 2 === 0) client.send({ id: sent, method: "Page.captureScreenshot", params: {} });
    else page.event("Page.screencastFrame", { data: quarter });
    await new Promise((resolve) => setImmediate(resolve));
  }

  expect(gone()).toBe(1);
  // The relay closes only once it let go of the client's socket; the client, whose window is
  // full, would read that end only after everything still in flight, so it lets go itself.
  await relay.closed;
  client.destroy();
});

it("forwards nothing its client sends once its owner ends it", async () => {
  const page = pageDebugger();
  const { relay } = await relayFor(page);
  const ws = await connect(relay.endpoint);
  ws.send(JSON.stringify({ id: 1, method: "Runtime.awaitPromise", params: {} }));
  await vi.waitFor(() => expect(page.sent).toHaveLength(1));
  // The client answers its ended command with another, which reaches the relay after its close
  // went out and before the client's own close comes back.
  ws.once("message", () =>
    ws.send(JSON.stringify({ id: 2, method: "Runtime.evaluate", params: { expression: "1" } })),
  );

  await relay.close();

  expect(page.sent.map((each) => each.method)).toEqual(["Runtime.awaitPromise"]);
});

it("cuts a client that never answers its close once its last answers had their time", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const page = pageDebugger();
    const { relay, gone } = await relayFor(page, { closeWithinMs: 1_000 });
    const client = await stalledClient(relay, true);
    const closing = relay.close();

    vi.advanceTimersByTime(1_000);

    await closing;
    await client.closed;
    expect(gone()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("forwards nothing after a frame that is no command, and cuts a client that never answers that close", async () => {
  const page = pageDebugger();
  const { relay, gone } = await relayFor(page, { closeWithinMs: 200 });
  const client = await stalledClient(relay, true);

  client.sendAll("not a command", {
    id: 1,
    method: "Runtime.evaluate",
    params: { expression: "1" },
  });

  await relay.closed;
  await client.closed;
  expect(page.sent).toEqual([]);
  expect(gone()).toBe(1);
});

/**
 * An upgrade the relay refuses for its Origin, from a peer that keeps its own
 * side open after and goes on sending: `closed` settles once the relay let go
 * of the socket, which the computer then answers with a reset.
 */
function refusedPeer(
  relay: PageRelay,
): Promise<{ status: string; closed: Promise<void>; reset: () => void }> {
  const { port, pathname } = new URL(relay.endpoint);
  return new Promise((resolve) => {
    const socket = connectTcp({ port: Number(port), host: "127.0.0.1", allowHalfOpen: true }, () =>
      socket.write(
        `GET ${pathname} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: https://example.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 7).toString("base64")}\r\n\r\n`,
      ),
    );
    const talking = setInterval(() => socket.write("x"), 20);
    const closed = new Promise<void>((done) =>
      socket.once("close", () => {
        clearInterval(talking);
        done();
      }),
    );
    socket.once("data", (data) =>
      resolve({
        status: String(data).split("\r\n")[0] ?? "",
        closed,
        reset: () => socket.resetAndDestroy(),
      }),
    );
    socket.on("error", () => undefined);
  });
}

it("cuts a refused peer that keeps its side open once its time passes", async () => {
  const page = pageDebugger();
  const { relay, refusals } = await relayFor(page, { closeWithinMs: 200 });
  const peer = await refusedPeer(relay);
  expect(peer.status).toBe("HTTP/1.1 403 Forbidden");

  await peer.closed;

  expect(refusals).toEqual(["403 origin"]);
  // The relay itself goes on: its client still gets in.
  const ws = await connect(relay.endpoint);
  ws.close();
});

it("ends without waiting on a refused peer that keeps its side open", async () => {
  const page = pageDebugger();
  const { relay } = await relayFor(page, { closeWithinMs: 60_000 });
  const peer = await refusedPeer(relay);
  expect(peer.status).toBe("HTTP/1.1 403 Forbidden");

  await relay.close();

  await peer.closed;
});

it("lets go of a refused peer that resets its connection, and goes on", async () => {
  const errors: unknown[] = [];
  const heard = (error: unknown) => errors.push(error);
  process.on("uncaughtException", heard);
  try {
    const page = pageDebugger();
    const { relay } = await relayFor(page, { closeWithinMs: 60_000 });
    const peer = await refusedPeer(relay);
    expect(peer.status).toBe("HTTP/1.1 403 Forbidden");

    peer.reset();
    await peer.closed;
    // The reset reaches the relay's side of the socket as a read error a moment later.
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(errors).toEqual([]);
    const ws = await connect(relay.endpoint);
    ws.close();
  } finally {
    process.off("uncaughtException", heard);
  }
});

it("forwards nothing its client sent once its socket started closing, though ws hands it over after", async () => {
  // The relay's side of its one client, as ws makes it in the upgrade.
  const made: WebSocket[] = [];
  const upgrade = WebSocketServer.prototype.handleUpgrade;
  const spy = vi.spyOn(WebSocketServer.prototype, "handleUpgrade").mockImplementation(function (
    this: WebSocketServer,
    request,
    socket,
    head,
    done,
  ) {
    upgrade.call(this, request, socket, head, (ws, req) => {
      made.push(ws);
      done(ws, req);
    });
  });
  try {
    const page = pageDebugger();
    const { relay, gone } = await relayFor(page);
    const ws = await connect(relay.endpoint);
    const [own] = made;
    if (!own) throw new Error("no socket made");
    const raw = (own as unknown as { _socket: import("node:net").Socket })._socket;
    // The client's command waits unread on the relay's socket when that socket closes: ws then
    // marks the socket closing and only after reads what was waiting and hands it over.
    raw.pause();
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "1" } }));
    await vi.waitFor(() => expect(raw.readableLength).toBeGreaterThan(0));
    raw.destroy();

    await relay.closed;
    expect(page.sent).toEqual([]);
    expect(gone()).toBe(1);
  } finally {
    spy.mockRestore();
  }
});
