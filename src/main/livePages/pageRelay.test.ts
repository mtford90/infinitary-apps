import { request } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { type PageRelay, type RelayTarget, startPageRelay } from "./pageRelay";

// Intent: INFI-68's plan for the window's live pages - the relay binds to loopback only, is
// private to the paired programs through an unlogged key, admits one client, refuses what the
// page protocol never sends, and ends with its client.

type Sent = { method: string; params: Record<string, unknown>; sessionId?: string };

/** The page's debugger as the relay sees it: answers each command with its own method, and sends events on demand. */
function pageDebugger() {
  const sent: Sent[] = [];
  let hear: ((method: string, params: unknown, sessionId?: string) => void) | null = null;
  const target: RelayTarget = {
    send: async (method, params, sessionId) => {
      sent.push({ method, params, ...(sessionId ? { sessionId } : {}) });
      return { answered: method };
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

async function relayFor(page: ReturnType<typeof pageDebugger>) {
  let gone = 0;
  const refusals: string[] = [];
  const relay = await startPageRelay({
    target: page.target,
    onClientGone: () => {
      gone++;
    },
    onRefused: (refusal) => refusals.push(`${refusal.status} ${refusal.why}`),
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

  await expect(connect(`${base}/not-the-key`)).rejects.toThrow("refused 404");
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
  page.event("Target.attachedToTarget", { sessionId: "frame-1" });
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
