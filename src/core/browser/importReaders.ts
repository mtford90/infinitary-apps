import { open } from "node:fs/promises";
import { inflateRaw, inflateRawSync, constants as zlib } from "node:zlib";
import type {
  BrowserImportCategory,
  BrowserImportRefusal,
  NeverImported,
} from "@shared/browserImports";
import { Parser } from "htmlparser2";
import type { HostChildSpawner } from "../host";

/**
 * Reading another browser's export files for the import (docs/task-browser.md,
 * "Imported bookmarks and history"): a bookmarks file in the Netscape HTML
 * format every browser exports, Safari's history JSON, and Safari's export
 * ZIP, which holds both beside files the import never reads. Nothing here
 * looks for a browser's profile: it reads only the one file the captain
 * chose, and only for the entries it shows them before anything is kept.
 */

/** The largest file the import reads, and the most any one file inside a ZIP may inflate to. */
const LARGEST_FILE = 512 * 1024 * 1024;
const LARGEST_INFLATED = 256 * 1024 * 1024;
/** The longest address kept; a longer one is skipped, as no address field suggests it. */
const LONGEST_URL = 2048;
const LONGEST_TITLE = 500;
/** The bytes read to know a file by its start: Safari's metadata, or the bookmarks format's mark. */
const HEAD = 1024;
/** The most entries one import keeps of a category, newest first; the rest count as skipped. */
const PER_IMPORT = 100_000;

export type ReadEntry = { url: string; title: string; visits?: number; at?: number };

type Found = { entries: ReadEntry[]; skipped: number };

/**
 * What one file gave: each category's entries once per address, newest
 * first, at most `PER_IMPORT`, and how many it skipped, those past the most
 * included.
 */
type ReadExport = {
  bookmarks: Found;
  history: Found;
  notYet: BrowserImportCategory[];
  neverImported: NeverImported[];
};

type ReadAnswer = { ok: true; read: ReadExport } | { ok: false; reason: BrowserImportRefusal };

/** What the core sends the process an export is read in (./importReaderProcess.ts), and its answer. */
export type ImportReaderOrder = { type: "read"; path: string };
export type ImportReaderAnswer = { type: "read"; answer: ReadAnswer };

class Refused extends Error {
  constructor(readonly reason: BrowserImportRefusal) {
    super(reason);
  }
}

/**
 * An address as the import keeps it: http or https only, with any user name
 * or password in it taken out, so a bookmark never carries a credential.
 */
function webAddress(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.username = "";
  url.password = "";
  const href = url.href;
  return href.length > LONGEST_URL ? null : href;
}

function cleanTitle(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, LONGEST_TITLE);
}

/**
 * A visit count or a time in milliseconds as the store keeps it: a whole
 * number JSON writes back exactly, or none. A JSON number such as 1e400
 * reads as Infinity, which the store would write as null and then discard
 * the whole file at its next read.
 */
function whole(value: number): number | undefined {
  if (!Number.isFinite(value)) return undefined;
  const floored = Math.floor(value);
  return floored >= 1 && floored <= Number.MAX_SAFE_INTEGER ? floored : undefined;
}

const BOOKMARKS_MARK = /<!DOCTYPE\s+NETSCAPE-Bookmark-file-1>/i;

/** The links of a Netscape bookmarks file, in the order it lists them. */
function bookmarksOf(text: string): Found {
  const entries: ReadEntry[] = [];
  let skipped = 0;
  let link: { href: string; added: string | undefined; title: string } | null = null;
  const parser = new Parser({
    onopentag(name, attributes) {
      if (name === "a")
        link = { href: attributes.href ?? "", added: attributes.add_date, title: "" };
    },
    ontext(words) {
      if (link) link.title += words;
    },
    onclosetag(name) {
      if (name !== "a" || !link) return;
      const url = webAddress(link.href);
      if (url) {
        // ADD_DATE is in seconds since 1970.
        const at = whole(Number(link.added) * 1000);
        entries.push({ url, title: cleanTitle(link.title), ...(at ? { at } : {}) });
      } else skipped++;
      link = null;
    },
  });
  parser.end(text);
  return { entries, skipped };
}

/**
 * The metadata Safari puts first in each JSON file of its export
 * (developer.apple.com, "Importing data exported from Safari"), read from
 * the file's first bytes alone, so a payment cards file is never read past
 * its metadata. A file that does not open with it is not Safari's.
 */
function safariDataType(head: string): string | null {
  const match = /^\s*\{\s*"metadata"\s*:\s*(\{[^{}]*\})/.exec(head);
  if (!match?.[1]) return null;
  try {
    const metadata: unknown = JSON.parse(match[1]);
    const type = (metadata as { data_type?: unknown }).data_type;
    return typeof type === "string" ? type : null;
  } catch {
    return null;
  }
}

/** Safari's history JSON: one entry per address, its visits and its latest visit. */
function historyOf(text: string): Found {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Refused("unreadable");
  }
  const items = (parsed as { history?: unknown }).history;
  if (!Array.isArray(items)) throw new Refused("unreadable");
  const entries: ReadEntry[] = [];
  let skipped = 0;
  for (const item of items) {
    const record = (item ?? {}) as Record<string, unknown>;
    const url = webAddress(record.url);
    if (!url) {
      skipped++;
      continue;
    }
    // Apple names the count visits_count; some exports of the same shape write visit_count.
    const visits = record.visits_count ?? record.visit_count;
    const time = record.time_usec;
    const count = typeof visits === "number" ? whole(visits) : undefined;
    // time_usec is microseconds since 1970.
    const at = typeof time === "number" ? whole(time / 1000) : undefined;
    entries.push({
      url,
      title: cleanTitle(record.title),
      ...(count ? { visits: count } : {}),
      ...(at ? { at } : {}),
    });
  }
  return { entries, skipped };
}

const ZIP_END = 0x06054b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_LOCAL = 0x04034b50;

type ZipEntry = { name: string; method: number; size: number; inflated: number; local: number };

/** The files a ZIP lists in its central directory; ZIP64 and split archives are refused. */
function zipEntries(zip: Buffer): ZipEntry[] {
  const from = Math.max(0, zip.length - 22 - 0xffff);
  let end = -1;
  for (let at = zip.length - 22; at >= from; at--) {
    if (zip.readUInt32LE(at) === ZIP_END) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Refused("unreadable");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Refused("unreadable");
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== ZIP_CENTRAL)
      throw new Refused("unreadable");
    const flags = zip.readUInt16LE(at + 8);
    const nameLength = zip.readUInt16LE(at + 28);
    const skip = nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const entry = {
      name: zip.toString("utf8", at + 46, at + 46 + nameLength),
      method: zip.readUInt16LE(at + 10),
      size: zip.readUInt32LE(at + 20),
      inflated: zip.readUInt32LE(at + 24),
      local: zip.readUInt32LE(at + 42),
    };
    // An encrypted file (flag bit 0) is never Safari's and is left unread.
    if ((flags & 1) === 0) entries.push(entry);
    at += 46 + skip;
  }
  return entries;
}

/** Where an entry's stored bytes start, after its local header. */
function dataOf(zip: Buffer, entry: ZipEntry): Buffer {
  const at = entry.local;
  if (at + 30 > zip.length || zip.readUInt32LE(at) !== ZIP_LOCAL) throw new Refused("unreadable");
  const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
  if (start + entry.size > zip.length) throw new Refused("unreadable");
  return zip.subarray(start, start + entry.size);
}

/**
 * The first KB of an entry, enough to read Safari's metadata. A kilobyte of
 * deflated data can inflate to a megabyte, so the input grows a step at a
 * time and each step inflates no more than `HEAD`: a payment cards file is
 * never inflated past its first kilobyte.
 */
function headOf(zip: Buffer, entry: ZipEntry): string {
  const data = dataOf(zip, entry);
  if (entry.method === 0) return data.subarray(0, HEAD).toString("utf8");
  if (entry.method !== 8) return "";
  let head = Buffer.alloc(0);
  for (let length = 16; head.length < HEAD; length *= 2) {
    try {
      head = inflateRawSync(data.subarray(0, length), {
        finishFlush: zlib.Z_SYNC_FLUSH,
        maxOutputLength: HEAD,
      });
    } catch {
      // Past HEAD, or input cut mid-symbol: keep what the last step gave.
      break;
    }
    if (length >= data.length) break;
  }
  return head.toString("utf8");
}

async function textOf(zip: Buffer, entry: ZipEntry): Promise<string> {
  if (entry.inflated > LARGEST_INFLATED) throw new Refused("too-large");
  const data = dataOf(zip, entry);
  if (entry.method === 0) return data.toString("utf8");
  if (entry.method !== 8) throw new Refused("unreadable");
  const inflated = await new Promise<Buffer>((done, fail) =>
    inflateRaw(data, { maxOutputLength: LARGEST_INFLATED }, (error, out) =>
      error ? fail(error) : done(out),
    ),
  ).catch((error: unknown) => {
    throw new Refused(error instanceof RangeError ? "too-large" : "unreadable");
  });
  return inflated.toString("utf8");
}

function emptyRead(): ReadExport {
  return {
    bookmarks: { entries: [], skipped: 0 },
    history: { entries: [], skipped: 0 },
    notYet: [],
    neverImported: [],
  };
}

function addOnce<T>(list: T[], value: T): void {
  if (!list.includes(value)) list.push(value);
}

/** One by one: a spread of a large list would pass more arguments than a call takes. */
function addFound(into: Found, found: Found): void {
  for (const entry of found.entries) into.entries.push(entry);
  into.skipped += found.skipped;
}

/** One entry per address: visits add up, the latest visit and its title win. */
function merged(entries: readonly ReadEntry[]): ReadEntry[] {
  const byUrl = new Map<string, ReadEntry>();
  for (const entry of entries) {
    const was = byUrl.get(entry.url);
    if (!was) {
      byUrl.set(entry.url, { ...entry });
      continue;
    }
    const newer = (entry.at ?? 0) > (was.at ?? 0);
    byUrl.set(entry.url, {
      url: entry.url,
      title: (newer ? entry.title : was.title) || was.title || entry.title,
      ...(was.visits || entry.visits
        ? { visits: Math.min((was.visits ?? 0) + (entry.visits ?? 0), Number.MAX_SAFE_INTEGER) }
        : {}),
      ...(was.at || entry.at ? { at: Math.max(was.at ?? 0, entry.at ?? 0) } : {}),
    });
  }
  return [...byUrl.values()];
}

/** A category as one import keeps it: once each, newest first, at most `PER_IMPORT`. */
function held(found: Found): Found {
  const entries = merged(found.entries).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return {
    entries: entries.slice(0, PER_IMPORT),
    skipped: found.skipped + Math.max(0, entries.length - PER_IMPORT),
  };
}

/**
 * Safari's export ZIP. Its files carry localized names, so each is known by
 * its contents: an HTML file by the bookmarks format's own mark, a JSON file
 * by the metadata Safari writes first. The passwords file (the export's one
 * CSV) is never inflated; the payment cards and extensions files are
 * inflated no further than their first kilobyte, to read that metadata, and
 * only noted.
 */
async function readZip(zip: Buffer, signal: AbortSignal): Promise<ReadExport> {
  const read = emptyRead();
  for (const entry of zipEntries(zip)) {
    if (signal.aborted) throw new Refused("cancelled");
    const name = entry.name.toLowerCase();
    if (name.endsWith("/") || name.startsWith("__macosx/")) continue;
    if (name.endsWith(".csv")) {
      addOnce(read.neverImported, "passwords");
      continue;
    }
    if (name.endsWith(".html") || name.endsWith(".htm")) {
      if (!BOOKMARKS_MARK.test(headOf(zip, entry))) continue;
      addFound(read.bookmarks, bookmarksOf(await textOf(zip, entry)));
      continue;
    }
    if (!name.endsWith(".json")) continue;
    const type = safariDataType(headOf(zip, entry));
    if (type === "payment_cards") addOnce(read.neverImported, "payment-cards");
    else if (type === "extensions") addOnce(read.notYet, "extensions");
    else if (type === "history") {
      addFound(read.history, historyOf(await textOf(zip, entry)));
    }
  }
  return read;
}

/**
 * Reads the one file the captain chose: a ZIP, a JSON or an HTML file,
 * known by its first bytes rather than its name. Cancel stops it between
 * steps; nothing it read is kept here.
 */
export async function readExport(path: string, signal: AbortSignal): Promise<ReadAnswer> {
  try {
    const handle = await open(path, "r");
    let data: Buffer;
    try {
      const { size } = await handle.stat();
      if (size > LARGEST_FILE) throw new Refused("too-large");
      const head = Buffer.alloc(Math.min(size, HEAD));
      await handle.read(head, 0, head.length, 0);
      const start = head.toString("utf8");
      // A JSON file is read whole only once its metadata says it is history.
      if (/^\s*\{/.test(start)) {
        const type = safariDataType(start);
        if (type === "payment_cards") throw new Refused("payment-cards");
        if (type !== "history") throw new Refused("unreadable");
      } else if (head.readUInt32LE(0) !== ZIP_LOCAL && !BOOKMARKS_MARK.test(start)) {
        throw new Refused("unreadable");
      }
      data = await handle.readFile({ signal });
    } finally {
      await handle.close();
    }
    if (signal.aborted) throw new Refused("cancelled");
    let read: ReadExport;
    if (data.length >= 4 && data.readUInt32LE(0) === ZIP_LOCAL) read = await readZip(data, signal);
    else {
      read = emptyRead();
      const text = data.toString("utf8");
      if (/^\s*\{/.test(text)) read.history = historyOf(text);
      else read.bookmarks = bookmarksOf(text);
    }
    if (signal.aborted) throw new Refused("cancelled");
    const usable = read.bookmarks.entries.length + read.history.entries.length;
    if (usable === 0) return { ok: false, reason: "empty" };
    return {
      ok: true,
      read: { ...read, bookmarks: held(read.bookmarks), history: held(read.history) },
    };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.reason };
    if (signal.aborted || (error as { name?: string }).name === "AbortError")
      return { ok: false, reason: "cancelled" };
    return { ok: false, reason: "unreadable" };
  }
}

/** The reader process's name in the system's process list, as the app starts it. */
// i18n-exempt: a process's service name, read by the system and the journey that finds it
export const IMPORT_READER_SERVICE = "Infinitary Browser Import";

/**
 * Reads the file in a process of its own (./importReaderProcess.ts), so a
 * large file never stops the core's thread, and Cancel stops that process.
 * With no process to start - a test, or a host without one - it reads here.
 */
export function readExportThrough(
  spawner: HostChildSpawner | undefined,
  path: string,
  signal: AbortSignal,
): Promise<ReadAnswer> {
  if (!spawner) return readExport(path, signal);
  if (signal.aborted) return Promise.resolve({ ok: false, reason: "cancelled" });
  return new Promise((resolve) => {
    const child = spawner.spawn();
    let answered = false;
    const answer = (value: ReadAnswer): void => {
      if (answered) return;
      answered = true;
      signal.removeEventListener("abort", stop);
      child.kill();
      resolve(value);
    };
    const stop = (): void => answer({ ok: false, reason: "cancelled" });
    signal.addEventListener("abort", stop, { once: true });
    child.onMessage((raw) => {
      const message = raw as ImportReaderAnswer;
      if (message?.type === "read") answer(message.answer);
    });
    child.onExit(() => answer({ ok: false, reason: "unreadable" }));
    const order: ImportReaderOrder = { type: "read", path };
    child.postMessage(order);
  });
}
