import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import {
  WEBHOOK_BYTES,
  WEBHOOK_PORT,
  type WebhookOrder,
  type WebhookReply,
} from "@shared/botWebhooks";
import Database from "better-sqlite3";
import type { ClientTailscaleDialer } from "../tailscale/clientDialer";
import type { TailscaleListen } from "../tailscale/tailscaleService";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const CALLS_PER_HOUR = 200;
const MAINTENANCE_MS = 60_000;
const REQUEST_MS = 15_000;
const PATH = /^\/hooks\/([0-9a-f-]{36})\/([0-9a-f]{64})$/;

/** One private spool on the receiving computer, never part of the first mate's moved or replicated record. */
export class WebhookDoor {
  private db?: Database.Database;
  private listener?: TailscaleListen;
  private opening?: Promise<TailscaleListen>;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private readonly http = createServer(
    { requestTimeout: REQUEST_MS, headersTimeout: REQUEST_MS },
    (request, response) => {
      response.shouldKeepAlive = false;
      void this.accept(request, response).catch(() => response.writeHead(503).end());
    },
  );
  private readonly sockets = new Set<Socket>();

  constructor(
    private readonly dir: string,
    private readonly network: Pick<ClientTailscaleDialer, "listen"> | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    if (existsSync(join(this.dir, "calls.db"))) this.maintain();
  }

  private store(): Database.Database {
    if (this.stopped) throw new Error("Webhook receiver stopped.");
    if (this.db) return this.db;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const db = new Database(join(this.dir, "calls.db"));
    // i18n-exempt: receiver database SQL, not display text
    db.pragma("secure_delete = ON");
    // i18n-exempt: receiver database SQL, not display text
    db.exec(`CREATE TABLE IF NOT EXISTS addresses(id TEXT PRIMARY KEY, key TEXT NOT NULL, domain TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS calls(seq INTEGER PRIMARY KEY AUTOINCREMENT, address TEXT NOT NULL REFERENCES addresses(id) ON DELETE CASCADE, at INTEGER NOT NULL, body TEXT);
      CREATE INDEX IF NOT EXISTS pending ON calls(address,seq);
      CREATE INDEX IF NOT EXISTS recent ON calls(address,at);`);
    this.db = db;
    return db;
  }

  private listen(): Promise<TailscaleListen> {
    if (this.listener) return Promise.resolve(this.listener);
    if (this.opening) return this.opening;
    if (!this.network || this.stopped) throw new Error("Funnel unavailable.");
    this.opening = this.network
      .listen("funnel", (socket) => {
        if (!this.listener || this.stopped) {
          socket.destroy();
          return;
        }
        this.sockets.add(socket);
        socket.once("close", () => this.sockets.delete(socket));
        const deadline = setTimeout(() => socket.destroy(), REQUEST_MS);
        socket.once("close", () => clearTimeout(deadline));
        this.http.emit("connection", socket);
      })
      .then((live) => {
        if (!live.funnelDomain || this.stopped) {
          live.close();
          throw new Error("Funnel unavailable.");
        }
        this.listener = live;
        void live.ended.then(() => {
          if (this.listener === live) this.listener = undefined;
        });
        return live;
      })
      .finally(() => {
        this.opening = undefined;
      });
    return this.opening;
  }

  private maintain(): void {
    this.timer ??= setInterval(() => this.maintain(), MAINTENANCE_MS);
    this.timer.unref();
    try {
      const db = this.store();
      // i18n-exempt: receiver database SQL, not display text
      db.prepare("DELETE FROM calls WHERE at <= ? OR (body IS NULL AND at <= ?)").run(
        this.now() - DAY,
        this.now() - HOUR,
      );
      // i18n-exempt: receiver database SQL, not display text
      if (!db.prepare("SELECT 1 FROM addresses LIMIT 1").get()) this.closeListener();
      else void this.listen().catch(() => undefined);
    } catch {
      // An unreadable spool cannot acknowledge a call. Retry on the maintenance tick.
      this.listener?.close();
    }
  }

  private closeListener(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.listener?.close();
    this.listener = undefined;
    for (const socket of this.sockets) socket.destroy();
  }

  stop(): void {
    this.stopped = true;
    this.closeListener();
    this.db?.close();
  }

  private credential(id: string) {
    return this.store()
      .prepare<[string], { key: string; domain: string }>(
        // i18n-exempt: receiver database SQL, not display text
        "SELECT key,domain FROM addresses WHERE id=?",
      )
      .get(id);
  }

  private async accept(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const match = req.method === "POST" && PATH.exec(req.url ?? "");
    const id = match ? match[1] : undefined;
    const saved = id && this.credential(id);
    if (
      !match ||
      !id ||
      !saved ||
      saved.domain !== this.listener?.funnelDomain ||
      !timingSafeEqual(Buffer.from(saved.key), Buffer.from(match[2] ?? ""))
    ) {
      res.writeHead(404).end();
      return;
    }
    const bytes = Buffer.alloc(WEBHOOK_BYTES);
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += (chunk as Buffer).copy(bytes, size);
      if (size === WEBHOOK_BYTES) break;
    }
    // A partial final code point is not part of the first 4 KiB. Bound malformed UTF-8 after decoding too.
    const text = new TextDecoder().decode(bytes.subarray(0, size), { stream: true });
    const body = new TextDecoder().decode(Buffer.from(text).subarray(0, WEBHOOK_BYTES), {
      stream: true,
    });
    const db = this.store();
    const now = this.now();
    if (this.credential(id)?.key !== saved.key) {
      res.writeHead(404).end();
      return;
    }
    // The count and insert share one statement, including simultaneous posts and already delivered calls.
    const result = db
      // i18n-exempt: receiver database SQL, not display text
      .prepare(`INSERT INTO calls(address,at,body) SELECT ?,?,? WHERE
      (SELECT count(*) FROM calls WHERE address=? AND at>?) < ?`)
      .run(id, now, body, id, now - HOUR, CALLS_PER_HOUR);
    res.writeHead(result.changes ? 202 : 429).end();
  }

  async order(order: WebhookOrder): Promise<WebhookReply> {
    const db = this.store();
    const id = order.address;
    if (order.kind === "revoke") {
      // i18n-exempt: receiver database SQL, not display text
      db.prepare("DELETE FROM addresses WHERE id=?").run(id);
      this.maintain();
      return {};
    }
    if (order.kind === "open") {
      const live = await this.listen();
      try {
        // i18n-exempt: receiver database SQL, not display text
        db.prepare("INSERT INTO addresses VALUES(?,?,?)").run(
          id,
          randomBytes(32).toString("hex"),
          live.funnelDomain,
        );
      } finally {
        if (!this.stopped) this.maintain();
      }
      return {};
    }
    const saved = this.credential(id);
    if (!saved) throw new Error("Unknown webhook address.");
    if (order.kind === "copy") {
      const live = await this.listen();
      if (saved.domain !== live.funnelDomain || this.credential(id)?.key !== saved.key)
        throw new Error("Webhook address changed.");
      return { url: `https://${saved.domain}:${WEBHOOK_PORT}/hooks/${id}/${saved.key}` };
    }
    // The next look acknowledges only the cursor Automation committed with the run. First look (including resume) skips old calls.
    const cursor =
      order.cursor ??
      db
        .prepare<[string], { last: number }>(
          "SELECT coalesce(max(seq),0) AS last FROM calls WHERE address=?",
        )
        .get(id)?.last ??
      0;
    // i18n-exempt: receiver database SQL, not display text
    db.prepare("UPDATE calls SET body=NULL WHERE address=? AND seq<=? AND body IS NOT NULL").run(
      id,
      cursor,
    );
    const next = db
      .prepare<[string, number, number], { seq: number; at: number; body: string }>(
        // i18n-exempt: receiver database SQL, not display text
        "SELECT seq,at,body FROM calls WHERE address=? AND seq>? AND at>? AND body IS NOT NULL ORDER BY seq LIMIT 1",
      )
      .get(id, cursor, this.now() - DAY);
    return next ? { cursor: next.seq, call: { at: next.at, body: next.body } } : { cursor };
  }
}
