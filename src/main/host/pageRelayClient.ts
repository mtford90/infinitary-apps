import { WebSocket } from "ws";
import type { SessionSend } from "./taskBrowserFrames";

// The relay accepts one driver per page. A command whose answer is lost is never retried.
const COMMAND_TIMEOUT_MS = 30_000;
const MAX_WAITING = 256;
const MAX_FRAME_BYTES = 32 * 1024 * 1024;

type PageProtocolEvent = (
  method: string,
  params: Record<string, unknown>,
  sessionId?: string,
) => void;
type Waiting = { resolve: (result: unknown) => void; reject: (error: Error) => void };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The endpoint is a credential handed over only by the paired window program. Never report it. */
export async function connectPageRelay(
  endpoint: string,
  event: PageProtocolEvent,
  disconnected: () => void,
  signal: AbortSignal,
): Promise<{ sendTo: SessionSend; close(): void; alive(): boolean }> {
  if (signal.aborted) throw new Error("Page relay ended");
  // A malformed offer never becomes a general-purpose dial, even from a local peer.
  if (!/^ws:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[a-f0-9]{64}\/[A-Za-z0-9_%.-]+$/.test(endpoint))
    throw new Error("Invalid page relay offer");
  let socket: WebSocket;
  try {
    socket = new WebSocket(endpoint, {
      handshakeTimeout: COMMAND_TIMEOUT_MS,
      followRedirects: false,
      perMessageDeflate: false,
      maxPayload: MAX_FRAME_BYTES,
    });
  } catch {
    throw new Error("Invalid page relay offer");
  }
  const pending = new Map<number, Waiting>();
  let next = 0;
  let ended = false;
  const alive = (): boolean => !ended && socket.readyState === WebSocket.OPEN;
  const end = (notify: boolean): void => {
    if (ended) return;
    ended = true;
    signal.removeEventListener("abort", abort);
    socket.terminate();
    for (const { reject } of pending.values()) reject(new Error("Page relay ended"));
    pending.clear();
    if (notify) disconnected();
  };
  const abort = (): void => end(false);
  signal.addEventListener("abort", abort, { once: true });
  socket.on("error", () => end(true));
  socket.on("close", () => end(true));
  socket.on("message", (body, binary) => {
    if (!alive()) return;
    try {
      if (binary) return end(true);
      const frame: unknown = JSON.parse(String(body));
      if (!record(frame)) return end(true);
      if (typeof frame.id === "number") {
        const answer = pending.get(frame.id);
        if (!answer) return;
        pending.delete(frame.id);
        if (record(frame.error)) {
          const message = typeof frame.error.message === "string" ? frame.error.message : "refused";
          answer.reject(new Error(message));
        } else if ("result" in frame) answer.resolve(frame.result);
        else {
          answer.reject(new Error("Invalid page relay answer"));
          end(true);
        }
      } else if (
        typeof frame.method === "string" &&
        (frame.params === undefined || record(frame.params)) &&
        (frame.sessionId === undefined || typeof frame.sessionId === "string")
      ) {
        event(frame.method, frame.params ?? {}, frame.sessionId);
      } else end(true);
    } catch {
      end(true);
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("close", () => reject(new Error("Page relay connection failed")));
  });

  const sendTo: SessionSend = <T>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ) => {
    if (!alive()) return Promise.reject(new Error("Page relay ended"));
    if (pending.size >= MAX_WAITING) return Promise.reject(new Error("Page relay is busy"));
    const id = next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => end(true), COMMAND_TIMEOUT_MS);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        socket.send(JSON.stringify({ id, method, params, sessionId }), (error) => {
          if (error) end(true);
        });
      } catch {
        end(true);
      }
    });
  };
  return { sendTo, close: () => end(false), alive };
}
