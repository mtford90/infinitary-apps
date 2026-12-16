import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { type RawData, type WebSocket, WebSocketServer } from "ws";

/**
 * A live page's relay (docs/task-browser.md, "A live page in the window"):
 * the one way the background program drives a page the window program
 * holds. It listens on loopback only, at a path holding its browser's key,
 * which is never logged, and its page; it admits one client once, and forwards only the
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
  "Input.cancelDragging",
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
/**
 * What may wait to reach a client that stopped reading, answers and events
 * alike; past it the client is cut, as the connection cuts a device that
 * falls behind (`maxBufferedBytes`, src/core/connection/connection.ts).
 */
const MAX_BUFFERED_BYTES = 32 * 1024 * 1024;
/** How long the relay waits for its one client before it closes. */
const CONNECT_WITHIN_MS = 30_000;
/**
 * How long a client has, once the relay ends, to read its last answers and
 * answer the close before it is cut, and a refused upgrade to read its
 * refusal; ws alone waits 30 seconds for a peer that never answers, and the
 * relay's end, the program's quit among them, waits for every socket.
 */
const CLOSE_WITHIN_MS = 1_000;

/** A browser's own key, which every relay of its pages shares and only its paired background holds. */
export function relayKey(): string {
  return randomBytes(32).toString("hex");
}

/** The path a page's relay answers at: the browser's key, then the page it drives. */
export function relayRoute(key: string, page: string): string {
  return `/${key}/${encodeURIComponent(page)}`;
}

/**
 * Whether an upgrade request may become the relay's client. A browser page
 * always sends an Origin, so any Origin is refused; the Host must name this
 * loopback port, so a name that resolves here from elsewhere (DNS
 * rebinding) is refused; the path must be exactly the browser's key and
 * this page; and only one client is ever admitted.
 */
export function admit(
  request: Pick<IncomingMessage, "url" | "headers">,
  port: number,
  route: string,
  taken: boolean,
): Admission {
  if (request.headers.origin !== undefined) return { ok: false, status: 403, why: "origin" };
  const host = request.headers.host;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
    return { ok: false, status: 403, why: "host" };
  if (!sameRoute(request.url ?? "", route)) return { ok: false, status: 404, why: "key" };
  if (taken) return { ok: false, status: 409, why: "taken" };
  return { ok: true };
}

function sameRoute(path: string, expected: string): boolean {
  const given = Buffer.from(path);
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

export type RelayRefusal = Admission & { ok: false };

export type PageRelay = {
  /** `ws://127.0.0.1:<port>/<key>/<page>`: hand it only to the paired background program. */
  readonly endpoint: string;
  readonly port: number;
  /** Resolves once the relay closed, for any reason. */
  readonly closed: Promise<void>;
  close(): Promise<void>;
};

export type PageRelayOptions = {
  target: RelayTarget;
  /** The browser's key (`relayKey`). */
  key: string;
  /** The page this relay drives, named in its path. */
  page: string;
  /** The client left, fell behind, or none came in time: the page it drove goes with it. */
  onClientGone?: () => void;
  /** A refused upgrade, by reason only; the key is never in it. */
  onRefused?: (refusal: RelayRefusal) => void;
  connectWithinMs?: number;
  closeWithinMs?: number;
  maxBufferedBytes?: number;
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
  notFrame: "only a frame is driven; another target is let run or detached",
  flatten: "Target.setAutoAttach needs flatten",
  busy: "too many commands",
  ended: "the page's relay ended",
} as const;

/**
 * A target the page's debugger attached (`Target.attachedToTarget`): the
 * session it came through, and whether it is a frame, the one kind the page
 * protocol drives (`FrameTargets`, src/main/host/taskBrowserFrames.ts).
 */
type Attached = { parent: string | undefined; frame: boolean };

/** Why the relay will not forward a command, or null when it may. */
function refusalOf(
  command: Command,
  sessions: ReadonlyMap<string, Attached>,
  pending: number,
): string | null {
  const { method, params, sessionId } = command;
  if (!RELAY_COMMANDS.has(method)) return method;
  if (sessionId !== undefined) {
    const target = sessions.get(sessionId);
    if (!target) return REFUSED.session;
    if (!target.frame && method !== "Runtime.runIfWaitingForDebugger") return REFUSED.notFrame;
  }
  if (method === "Target.setAutoAttach" && params.flatten !== true) return REFUSED.flatten;
  if (method === "Target.detachFromTarget") {
    // A target is let go through the session it came through, as the frame owner does.
    const child = typeof params.sessionId === "string" ? sessions.get(params.sessionId) : undefined;
    if (!child || child.parent !== sessionId) return REFUSED.session;
  }
  if (pending >= MAX_PENDING) return REFUSED.busy;
  return null;
}

/** Forgets a detached target and every target attached through it. */
function forget(sessions: Map<string, Attached>, gone: string): void {
  const leaving = new Set([gone]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [id, target] of sessions)
      if (!leaving.has(id) && target.parent !== undefined && leaving.has(target.parent)) {
        leaving.add(id);
        grew = true;
      }
  }
  for (const id of leaving) sessions.delete(id);
}

export async function startPageRelay(options: PageRelayOptions): Promise<PageRelay> {
  const route = relayRoute(options.key, options.page);
  const maxBuffered = options.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
  const closeWithin = options.closeWithinMs ?? CLOSE_WITHIN_MS;
  const server = createServer((_request, response) => {
    response.writeHead(404).end();
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_COMMAND_BYTES });
  const sessions = new Map<string, Attached>();
  /** The one client's seat: taken once a handshake completed, held while one is under way. */
  let taken = false;
  let upgrading: Duplex | null = null;
  let client: WebSocket | null = null;
  let unlisten: (() => void) | null = null;
  /** Each forwarded command still waiting for the page's answer. */
  const pending = new Set<{ id: number }>();
  /** Refused upgrades still open: each half-closed, and cut once its time passes or the relay ends. */
  const refused = new Set<Duplex>();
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

  /**
   * Ends the relay, whatever ends it: from its first moment nothing the
   * client sends reaches the page. `gone` when its client left, fell behind,
   * sent what is no command or never came, never when its owner closed it;
   * `farewell` is the close the client reads, or null to cut it at once.
   */
  const end = (
    gone: boolean,
    farewell: { code: number; reason?: string } | null = { code: 1001 },
  ): Promise<void> => {
    if (closing) return closing;
    clearTimeout(waiting);
    unlisten?.();
    unlisten = null;
    const leaving = client;
    client = null;
    upgrading?.destroy();
    upgrading = null;
    for (const socket of refused) socket.destroy();
    refused.clear();
    let cut: ReturnType<typeof setTimeout> | undefined;
    if (leaving && leaving.readyState === leaving.OPEN && farewell) {
      // Each command still waiting is answered, so the client's own wait settles.
      for (const { id } of pending)
        send(leaving, { id, error: { code: -32000, message: `refused: ${REFUSED.ended}` } });
      leaving.close(farewell.code, farewell.reason);
      cut = setTimeout(() => leaving.terminate(), closeWithin);
    } else leaving?.terminate();
    pending.clear();
    closing = new Promise<void>((resolve) => {
      sockets.close();
      server.close(() => resolve());
      server.closeAllConnections();
    }).then(() => {
      clearTimeout(cut);
      markClosed();
      if (gone) options.onClientGone?.();
    });
    return closing;
  };

  const waiting = setTimeout(() => void end(true), options.connectWithinMs ?? CONNECT_WITHIN_MS);

  /**
   * Answers a refused upgrade and half-closes its socket; a peer that never
   * closes its own side is cut once its time passes, so the server's close,
   * which waits for every socket, never waits on it.
   */
  const refuse = (socket: Duplex, refusal: RelayRefusal): void => {
    options.onRefused?.(refusal);
    refused.add(socket);
    // Node's server stops listening for a socket's errors once it hands the
    // socket to "upgrade", so an unanswered error here would end the program.
    socket.on("error", () => socket.destroy());
    const cut = setTimeout(() => socket.destroy(), closeWithin);
    socket.once("close", () => {
      clearTimeout(cut);
      refused.delete(socket);
    });
    // i18n-exempt: HTTP status lines, read by the refused client
    const words = { 403: "Forbidden", 404: "Not Found", 409: "Conflict" }[refusal.status];
    // i18n-exempt: an HTTP response, read by the refused client
    socket.end(
      `HTTP/1.1 ${refusal.status} ${words}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  };

  /** Every answer and event goes through here: a client that stopped reading is cut, not queued for. */
  function send(ws: WebSocket, message: unknown): void {
    if (ws.readyState !== ws.OPEN) return;
    const frame = JSON.stringify(message);
    if (ws.bufferedAmount + Buffer.byteLength(frame) > maxBuffered) {
      if (ws === client) void end(true, null);
      else ws.terminate();
      return;
    }
    ws.send(frame);
  }

  const onCommand = (ws: WebSocket, data: RawData): void => {
    // Once the relay ends or the socket starts closing nothing more reaches
    // the page: ws marks a socket closing, from either side, before it hands
    // over what was still buffered, and says it closed only after.
    if (client !== ws || ws.readyState !== ws.OPEN) return;
    const command = commandOf(data);
    if (command === null) {
      // A frame that is not a command at all ends the client: nothing it sends can be trusted.
      // i18n-exempt: a close reason the client reads, never shown to a person
      void end(true, { code: 1008, reason: "not a command" });
      return;
    }
    const { id, method, params, sessionId } = command;
    const refusal = refusalOf(command, sessions, pending.size);
    if (refusal) {
      send(ws, { id, error: { code: -32000, message: `refused: ${refusal}` } });
      return;
    }
    const waitingFor = { id };
    pending.add(waitingFor);
    // An answer that comes after the relay ended goes nowhere: the end let go of every command
    // still waiting, and answered each as ended only if its client's socket was still open.
    const answered = (message: unknown): void => {
      if (pending.delete(waitingFor)) send(ws, message);
    };
    void options.target.send(method, params, sessionId).then(
      (result) => answered({ id, result: result ?? {} }),
      (error: unknown) => answered({ id, error: { code: -32000, message: messageOf(error) } }),
    );
  };

  const onEvent = (ws: WebSocket, method: string, params: unknown, sessionId?: string): void => {
    const detail = (params ?? {}) as { sessionId?: unknown; targetInfo?: { type?: unknown } };
    if (method === "Target.attachedToTarget" && typeof detail.sessionId === "string")
      sessions.set(detail.sessionId, {
        parent: sessionId,
        frame: detail.targetInfo?.type === "iframe",
      });
    else if (method === "Target.detachedFromTarget" && typeof detail.sessionId === "string")
      forget(sessions, detail.sessionId);
    send(ws, { method, params, ...(sessionId ? { sessionId } : {}) });
  };

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const admission = admit(request, port, route, taken || upgrading !== null || closing !== null);
    if (!admission.ok) return refuse(socket, admission);
    // The seat is held only while this handshake is under way: one ws refuses
    // closes its socket without a client, and the wait for a client goes on.
    upgrading = socket;
    const abandoned = (): void => {
      if (upgrading === socket) upgrading = null;
    };
    socket.once("close", abandoned);
    sockets.handleUpgrade(request, socket, head, (ws) => {
      socket.off("close", abandoned);
      upgrading = null;
      if (closing) {
        ws.terminate();
        return;
      }
      taken = true;
      clearTimeout(waiting);
      client = ws;
      unlisten = options.target.listen((method, params, sessionId) =>
        onEvent(ws, method, params, sessionId),
      );
      ws.on("message", (data) => onCommand(ws, data));
      ws.on("close", () => void end(true));
      ws.on("error", () => void end(true));
    });
  });

  return {
    endpoint: `ws://127.0.0.1:${port}${route}`,
    port,
    closed,
    close: () => end(false),
  };
}
