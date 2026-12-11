import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { type RawData, type WebSocket, WebSocketServer } from "ws";

/**
 * A live page's relay (docs/task-browser.md, "A live page in the window"):
 * the one way the background program drives a page the window program
 * holds. It listens on loopback only, at a path holding a key of its own
 * that is never logged, admits one client once, and forwards only the
 * protocol commands the built-in engine's page protocol sends, to that
 * page's own debugger: no other page, no browser-wide target.
 */

/**
 * The commands the host's page protocol sends a built-in page
 * (`src/main/host/pageProtocol.ts`, `taskBrowserFrames.ts`, `wheelScroll.ts`
 * and `taskBrowser.ts`). Navigation, history and closing stay host
 * operations, never protocol ones; a command added there is added here, or
 * the relay refuses it by name.
 */
export const RELAY_COMMANDS: ReadonlySet<string> = new Set([
  "Accessibility.getFullAXTree",
  "DOM.enable",
  "DOM.focus",
  "DOM.getBoxModel",
  "DOM.getContentQuads",
  "DOM.getDocument",
  "DOM.getFrameOwner",
  "DOM.resolveNode",
  "DOM.scrollIntoViewIfNeeded",
  "DOM.setFileInputFiles",
  "DOMSnapshot.captureSnapshot",
  "DOMStorage.clear",
  "DOMStorage.getDOMStorageItems",
  "DOMStorage.setDOMStorageItem",
  "Emulation.setDeviceMetricsOverride",
  "Emulation.setFocusEmulationEnabled",
  "Input.dispatchKeyEvent",
  "Input.dispatchMouseEvent",
  "Input.insertText",
  "Log.enable",
  "Network.enable",
  "Page.addScriptToEvaluateOnNewDocument",
  "Page.captureScreenshot",
  "Page.enable",
  "Page.getFrameTree",
  "Page.getLayoutMetrics",
  "Page.handleJavaScriptDialog",
  "Page.screencastFrameAck",
  "Page.setInterceptFileChooserDialog",
  "Page.startScreencast",
  "Page.stopScreencast",
  "Runtime.addBinding",
  "Runtime.awaitPromise",
  "Runtime.callFunctionOn",
  "Runtime.enable",
  "Runtime.evaluate",
  "Runtime.runIfWaitingForDebugger",
  "Storage.getStorageKey",
  "Target.detachFromTarget",
  "Target.setAutoAttach",
]);

/** The page's own debugger, as the relay reaches it. */
export type RelayTarget = {
  send(method: string, params: Record<string, unknown>, sessionId?: string): Promise<unknown>;
  /** Hears every event the page's debugger sends until the returned function is called. */
  listen(onEvent: (method: string, params: unknown, sessionId?: string) => void): () => void;
};

export type Admission = { ok: true } | { ok: false; status: 403 | 404 | 409; why: string };

/** The largest frame the client may send; a bigger one ends the client. */
const MAX_COMMAND_BYTES = 4 * 1024 * 1024;
/** Commands still unanswered at once; past it the relay answers a refusal. */
const MAX_PENDING = 256;
/** How long the relay waits for its one client before it closes. */
const CONNECT_WITHIN_MS = 30_000;

/**
 * Whether an upgrade request may become the relay's client. A browser page
 * always sends an Origin, so any Origin is refused; the Host must name this
 * loopback port, so a name that resolves here from elsewhere (DNS
 * rebinding) is refused; the path must be exactly the key; and only one
 * client is ever admitted.
 */
export function admit(
  request: Pick<IncomingMessage, "url" | "headers">,
  port: number,
  key: string,
  taken: boolean,
): Admission {
  if (request.headers.origin !== undefined) return { ok: false, status: 403, why: "origin" };
  const host = request.headers.host;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
    return { ok: false, status: 403, why: "host" };
  if (!sameKey(request.url ?? "", `/${key}`)) return { ok: false, status: 404, why: "key" };
  if (taken) return { ok: false, status: 409, why: "taken" };
  return { ok: true };
}

function sameKey(path: string, expected: string): boolean {
  const given = Buffer.from(path);
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

export type RelayRefusal = Admission & { ok: false };

export type PageRelay = {
  /** `ws://127.0.0.1:<port>/<key>`: hand it only to the paired background program. */
  readonly endpoint: string;
  readonly port: number;
  /** Resolves once the relay closed, for any reason. */
  readonly closed: Promise<void>;
  close(): Promise<void>;
};

export type PageRelayOptions = {
  target: RelayTarget;
  /** The client left, or none came in time: the page it drove goes with it. */
  onClientGone?: () => void;
  /** A refused upgrade, by reason only; the key is never in it. */
  onRefused?: (refusal: RelayRefusal) => void;
  connectWithinMs?: number;
};

type Command = { id: number; method: string; params: Record<string, unknown>; sessionId?: string };

function commandOf(data: RawData): Command | null {
  let value: unknown;
  try {
    value = JSON.parse(String(data));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { id, method, params, sessionId } = value as Record<string, unknown>;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0) return null;
  if (typeof method !== "string") return null;
  if (params !== undefined && (typeof params !== "object" || params === null)) return null;
  if (sessionId !== undefined && typeof sessionId !== "string") return null;
  return {
    id,
    method,
    params: (params as Record<string, unknown> | undefined) ?? {},
    ...(sessionId === undefined ? {} : { sessionId }),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// i18n-exempt: protocol refusals the relay's client reads, never shown to a person
const REFUSED = {
  session: "unknown session",
  flatten: "Target.setAutoAttach needs flatten",
  busy: "too many commands",
} as const;

/** Why the relay will not forward a command, or null when it may. */
function refusalOf(
  command: Command,
  sessions: ReadonlySet<string>,
  pending: number,
): string | null {
  const { method, params, sessionId } = command;
  if (!RELAY_COMMANDS.has(method)) return method;
  if (sessionId !== undefined && !sessions.has(sessionId)) return REFUSED.session;
  if (method === "Target.setAutoAttach" && params.flatten !== true) return REFUSED.flatten;
  if (
    method === "Target.detachFromTarget" &&
    (typeof params.sessionId !== "string" || !sessions.has(params.sessionId))
  )
    return REFUSED.session;
  if (pending >= MAX_PENDING) return REFUSED.busy;
  return null;
}

export async function startPageRelay(options: PageRelayOptions): Promise<PageRelay> {
  const key = randomBytes(32).toString("hex");
  const server = createServer((_request, response) => {
    response.writeHead(404).end();
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_COMMAND_BYTES });
  /** Child targets the page's debugger attached (`Target.setAutoAttach`), by session. */
  const sessions = new Set<string>();
  let taken = false;
  let client: WebSocket | null = null;
  let unlisten: (() => void) | null = null;
  let pending = 0;
  let closing: Promise<void> | null = null;
  let markClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    markClosed = resolve;
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;

  /** Ends the relay; `gone` when its client left or never came, never when its owner closed it. */
  const end = (gone: boolean): Promise<void> => {
    if (closing) return closing;
    clearTimeout(waiting);
    unlisten?.();
    unlisten = null;
    const leaving = client;
    client = null;
    closing = new Promise<void>((resolve) => {
      leaving?.terminate();
      sockets.close();
      server.close(() => resolve());
      server.closeAllConnections();
    }).then(() => {
      markClosed();
      if (gone) options.onClientGone?.();
    });
    return closing;
  };

  const waiting = setTimeout(() => void end(true), options.connectWithinMs ?? CONNECT_WITHIN_MS);

  const refuse = (socket: Duplex, refusal: RelayRefusal): void => {
    options.onRefused?.(refusal);
    // i18n-exempt: HTTP status lines, read by the refused client
    const words = { 403: "Forbidden", 404: "Not Found", 409: "Conflict" }[refusal.status];
    // i18n-exempt: an HTTP response, read by the refused client
    socket.end(
      `HTTP/1.1 ${refusal.status} ${words}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  };

  const answer = (ws: WebSocket, id: number, outcome: { result: unknown } | { error: string }) => {
    if (ws.readyState !== ws.OPEN) return;
    ws.send(
      JSON.stringify(
        "error" in outcome
          ? { id, error: { code: -32000, message: outcome.error } }
          : { id, result: outcome.result },
      ),
    );
  };

  const onCommand = (ws: WebSocket, data: RawData): void => {
    const command = commandOf(data);
    if (command === null) {
      // A frame that is not a command at all ends the client: nothing it sends can be trusted.
      // i18n-exempt: a close reason the client reads, never shown to a person
      ws.close(1008, "not a command");
      return;
    }
    const { id, method, params, sessionId } = command;
    const refusal = refusalOf(command, sessions, pending);
    if (refusal) {
      answer(ws, id, { error: `refused: ${refusal}` });
      return;
    }
    pending++;
    // An answer that comes after the client left goes nowhere (`answer`).
    void options.target.send(method, params, sessionId).then(
      (result) => {
        pending--;
        answer(ws, id, { result: result ?? {} });
      },
      (error: unknown) => {
        pending--;
        answer(ws, id, { error: messageOf(error) });
      },
    );
  };

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const admission = admit(request, port, key, taken || closing !== null);
    if (!admission.ok) return refuse(socket, admission);
    taken = true;
    clearTimeout(waiting);
    sockets.handleUpgrade(request, socket, head, (ws) => {
      client = ws;
      unlisten = options.target.listen((method, params, sessionId) => {
        if (method === "Target.attachedToTarget") {
          const attached = (params as { sessionId?: unknown } | null)?.sessionId;
          if (typeof attached === "string") sessions.add(attached);
        } else if (method === "Target.detachedFromTarget") {
          const detached = (params as { sessionId?: unknown } | null)?.sessionId;
          if (typeof detached === "string") sessions.delete(detached);
        }
        if (ws.readyState === ws.OPEN)
          ws.send(JSON.stringify({ method, params, ...(sessionId ? { sessionId } : {}) }));
      });
      ws.on("message", (data) => onCommand(ws, data));
      ws.on("close", () => void end(true));
      ws.on("error", () => void end(true));
    });
  });

  return {
    endpoint: `ws://127.0.0.1:${port}/${key}`,
    port,
    closed,
    close: () => end(false),
  };
}
