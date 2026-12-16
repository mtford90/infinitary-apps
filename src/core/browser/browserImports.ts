import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import {
  type BrowserImportAnswer,
  type BrowserImportBatch,
  type BrowserImportHold,
  type BrowserImportPreview,
  type BrowserImportPreviewAnswer,
  type BrowserImportPreviewRequest,
  type BrowserImportRequest,
  type BrowserImportSource,
  type BrowserImportSuggestion,
  type BrowserImportsView,
  browserImportSourceSchema,
  categorySupport,
  IMPORTABLE,
  type ImportableCategory,
  importableCategorySchema,
  SUGGESTIONS_SHOWN,
} from "@shared/browserImports";
import { z } from "zod";
import type { HostChildSpawner } from "../host";
import type { SecretCustody } from "../secrets/custody";
import { type ReadEntry, readExportThrough } from "./importReaders";

/**
 * The bookmarks and history the captain imported on this computer
 * (docs/task-browser.md, "Imported bookmarks and history"). The home keeps
 * them in one file and is its one writer. Each import is a batch: an entry
 * names every batch that brought it, so removing one import takes away only
 * what no other import also brought, and importing a file again adds nothing
 * it already holds.
 *
 * Only this computer's window reads it - its channels are answered at the
 * home alone - and only to suggest addresses while the captain types in a
 * browser's address field. No task, crewmate, paired view or phone reads an
 * entry, and nothing here reaches a task's record.
 *
 * The file is sealed with a key only this app reads (`HostCapabilities.browserImportKey`,
 * a Mac's Keychain), because a crewmate's shell runs as the same person and
 * can read any file the app writes. With no such key, or where the home's
 * connection answers any program of the same person as it answers the
 * window (`HostCapabilities.browserImportWindowOnly` absent), the import is
 * held: it reads no export, keeps nothing, suggests nothing, and never falls
 * back to a plain file.
 */

/** The most entries this computer keeps. */
const KEPT_MOST = 200_000;
/** Previews kept while the captain decides; the oldest goes first. */
const PREVIEWS_KEPT = 3;

const entrySchema = z.object({
  kind: importableCategorySchema,
  url: z.string(),
  title: z.string(),
  visits: z.number().optional(),
  at: z.number().optional(),
  batches: z.array(z.string()).min(1),
});
type Entry = z.infer<typeof entrySchema>;

const batchSchema = z.object({
  id: z.string(),
  source: browserImportSourceSchema,
  file: z.string(),
  at: z.number(),
});

const fileSchema = z.object({
  version: z.literal(1),
  batches: z.array(batchSchema),
  entries: z.array(entrySchema),
});
type Kept = z.infer<typeof fileSchema>;
const EMPTY: Kept = { version: 1, batches: [], entries: [] };

/** The file as written: the kept entries sealed with AES-256-GCM. */
const sealedSchema = z.object({
  sealed: z.literal(1),
  iv: z.base64(),
  tag: z.base64(),
  data: z.base64(),
});
/** Binds the sealed bytes to this store, so no other file sealed with the same key reads as it. */
// i18n-exempt: bytes the cipher binds the sealed file to, never shown
const SEALED_FOR = Buffer.from("infinitary browser imports 1");
const KEY_BYTES = 32;

function seal(key: Buffer, kept: Kept): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(SEALED_FOR);
  const data = Buffer.concat([cipher.update(JSON.stringify(kept), "utf8"), cipher.final()]);
  const sealed = {
    sealed: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
  return `${JSON.stringify(sealed)}\n`;
}

/** The kept entries, or null for a file that was not sealed with this key or does not parse. */
function unseal(key: Buffer, text: string): Kept | null {
  try {
    const sealed = sealedSchema.parse(JSON.parse(text));
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"));
    decipher.setAAD(SEALED_FOR);
    decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(sealed.data, "base64")),
      decipher.final(),
    ]).toString("utf8");
    const parsed = fileSchema.safeParse(JSON.parse(plain));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The kept entries open, or why nothing can be read or kept now. */
type Opened = { ok: true; kept: Kept } | { ok: false; held: BrowserImportHold };

/** What a preview read, kept until the captain imports it or lets it go. */
type Held = {
  source: BrowserImportSource;
  file: string;
  entries: Record<ImportableCategory, ReadEntry[]>;
  skipped: Record<ImportableCategory, number>;
};

const keyOf = (kind: ImportableCategory, url: string): string => `${kind} ${url}`;

/** How well an entry answers what the captain typed: 0 when it does not. */
function score(entry: Entry, typed: string): number {
  const bare = entry.url.replace(/^https?:\/\//, "").toLowerCase();
  const host = bare.replace(/^www\./, "");
  if (host.startsWith(typed) || bare.startsWith(typed)) return 3;
  const title = entry.title.toLowerCase();
  if (title.startsWith(typed) || title.includes(` ${typed}`)) return 2;
  return bare.includes(typed) || title.includes(typed) ? 1 : 0;
}

export class BrowserImports {
  private kept: Kept | null = null;
  /** The key, once custody handed it; null until then. */
  private key: Buffer | null = null;
  private readonly previews = new Map<string, Held>();
  private readonly reading = new Map<string, AbortController>();
  /** Each read or write of the file and the key waits for the one before, so two imports never make two keys. */
  private turn: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;
  private readonly reader: HostChildSpawner | undefined;
  private readonly custody: SecretCustody | undefined;
  private readonly windowOnly: boolean;

  /**
   * `key` keeps the key that seals the file; absent, the import is held.
   * `windowOnly` says the home answers these channels to this computer's
   * window alone (`HostCapabilities.browserImportWindowOnly`); false, the
   * import is held before custody is asked, since a sealed store would still
   * answer an agent's shell. `reader` starts the process each export file is
   * read in (./importReaderProcess.ts); without it the file is read on this
   * thread.
   */
  constructor(
    private readonly file: string,
    options: {
      now?: () => number;
      reader?: HostChildSpawner;
      key?: SecretCustody;
      windowOnly?: boolean;
    } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.reader = options.reader;
    this.custody = options.key;
    this.windowOnly = options.windowOnly === true;
  }

  /** The imports as Settings lists them, newest first, each with what it alone added. */
  async view(): Promise<BrowserImportsView> {
    const opened = await this.inTurn(() => this.open());
    if (!opened.ok) return { available: true, held: opened.held, batches: [] };
    return { available: true, batches: listed(opened.kept) };
  }

  /**
   * Reads the chosen file and says what an import would do, writing nothing.
   * The window names the preview, so Cancel can stop it while it is read.
   */
  async preview(request: BrowserImportPreviewRequest): Promise<BrowserImportPreviewAnswer> {
    this.cancel(request.id);
    const stop = new AbortController();
    this.reading.set(request.id, stop);
    let answer: Awaited<ReturnType<typeof readExportThrough>>;
    let opened: Opened;
    try {
      // Held, no export is read at all.
      opened = await this.inTurn(() => this.open());
      if (!opened.ok) return { ok: false, reason: "held" };
      answer = await readExportThrough(this.reader, request.path, stop.signal);
    } finally {
      if (this.reading.get(request.id) === stop) this.reading.delete(request.id);
    }
    if (stop.signal.aborted) return { ok: false, reason: "cancelled" };
    if (!answer.ok) return answer;
    // Only Safari exports its history, so history in a file picked as another browser's is Safari's:
    // the preview would otherwise claim it for a browser the support list says has none.
    for (const category of IMPORTABLE) {
      const found = answer.read[category];
      if (found.entries.length + found.skipped === 0) continue;
      if (categorySupport(request.source, category) !== "export")
        return { ok: false, reason: "not-safari" };
    }
    const kept = new Set(opened.kept.entries.map((entry) => keyOf(entry.kind, entry.url)));
    const held: Held = {
      source: request.source,
      file: basename(request.path),
      entries: { bookmarks: [], history: [] },
      skipped: { bookmarks: 0, history: 0 },
    };
    const categories: BrowserImportPreview["categories"] = [];
    for (const category of IMPORTABLE) {
      const found = answer.read[category];
      if (found.entries.length === 0 && found.skipped === 0) continue;
      const entries = found.entries;
      held.entries[category] = entries;
      held.skipped[category] = found.skipped;
      const already = entries.filter((entry) => kept.has(keyOf(category, entry.url))).length;
      categories.push({
        category,
        adds: entries.length - already,
        already,
        skipped: held.skipped[category],
        samples: entries.slice(0, 5).map(({ title, url }) => ({ title, url })),
      });
    }
    this.previews.set(request.id, held);
    while (this.previews.size > PREVIEWS_KEPT) {
      const oldest = this.previews.keys().next().value;
      if (oldest === undefined) break;
      this.previews.delete(oldest);
    }
    return {
      ok: true,
      preview: {
        id: request.id,
        source: held.source,
        file: held.file,
        categories,
        notYet: answer.read.notYet,
        neverImported: answer.read.neverImported,
      },
    };
  }

  /** Stops a preview still being read, or lets a finished one go; nothing was written either way. */
  cancel(id: string): void {
    this.reading.get(id)?.abort();
    this.reading.delete(id);
    this.previews.delete(id);
  }

  /**
   * Imports the categories the captain ticked from a preview they saw. The
   * whole import is one write: a failure keeps nothing of it and keeps the
   * preview, so Try again repeats it, and an entry already kept is never
   * added twice.
   */
  import(request: BrowserImportRequest): Promise<BrowserImportAnswer> {
    return this.inTurn(async () => {
      const held = this.previews.get(request.id);
      if (!held) return { ok: false, reason: "gone" };
      const opened = await this.open();
      if (!opened.ok) return { ok: false, reason: "held" };
      const was = opened.kept;
      const batch = randomUUID();
      // A Map keeps each entry's place, so the file keeps its order across imports.
      const next = new Map(was.entries.map((entry) => [keyOf(entry.kind, entry.url), entry]));
      const counts: Extract<BrowserImportAnswer, { ok: true }>["counts"] = {};
      for (const category of new Set(request.categories)) {
        let added = 0;
        let already = 0;
        for (const found of held.entries[category]) {
          const key = keyOf(category, found.url);
          const entry = next.get(key);
          if (entry) {
            already++;
            next.set(key, { ...entry, batches: [...entry.batches, batch] });
          } else {
            added++;
            next.set(key, { kind: category, ...found, batches: [batch] });
          }
        }
        counts[category] = { added, already, skipped: held.skipped[category] };
      }
      if (next.size > KEPT_MOST) return { ok: false, reason: "full" };
      const kept: Kept = {
        version: 1,
        batches: [
          ...was.batches,
          { id: batch, source: held.source, file: held.file, at: this.now() },
        ],
        entries: [...next.values()],
      };
      const written = await this.write(kept);
      if (written !== "written") return { ok: false, reason: written };
      this.previews.delete(request.id);
      return { ok: true, batch, counts };
    });
  }

  /** Takes one import away: what it alone brought goes, what another import also brought stays. */
  async remove(id: string): Promise<BrowserImportsView> {
    await this.inTurn(async () => {
      const opened = await this.open();
      if (!opened.ok || !opened.kept.batches.some((batch) => batch.id === id)) return;
      const entries: Entry[] = [];
      for (const entry of opened.kept.entries) {
        const batches = entry.batches.filter((batch) => batch !== id);
        if (batches.length > 0) entries.push({ ...entry, batches });
      }
      const batches = opened.kept.batches.filter((batch) => batch.id !== id);
      await this.write({ version: 1, batches, entries });
    });
    return this.view();
  }

  /** Takes every import away and deletes the file, which needs no key, so it works while held too. */
  async removeAll(): Promise<BrowserImportsView> {
    await this.inTurn(() => {
      rmSync(this.file, { force: true });
      this.kept = EMPTY;
    });
    return this.view();
  }

  /**
   * The imported entries that answer what the captain typed, one per
   * address: the closest first, bookmarks before history, then the most
   * visited and the most recent.
   */
  async suggest(typed: string): Promise<BrowserImportSuggestion[]> {
    const query = typed.trim().toLowerCase();
    if (!query) return [];
    const opened = await this.inTurn(() => this.open());
    if (!opened.ok) return [];
    const best = new Map<string, { entry: Entry; score: number }>();
    for (const entry of opened.kept.entries) {
      const points = score(entry, query);
      if (points === 0) continue;
      const was = best.get(entry.url);
      const rank = points * 2 + (entry.kind === "bookmarks" ? 1 : 0);
      if (!was || rank > was.score) best.set(entry.url, { entry, score: rank });
    }
    return [...best.values()]
      .sort(
        (a, b) =>
          b.score - a.score ||
          (b.entry.visits ?? 0) - (a.entry.visits ?? 0) ||
          (b.entry.at ?? 0) - (a.entry.at ?? 0),
      )
      .slice(0, SUGGESTIONS_SHOWN)
      .map(({ entry }) => ({ url: entry.url, title: entry.title, kind: entry.kind }));
  }

  private inTurn<T>(work: () => T | Promise<T>): Promise<T> {
    const done = this.turn.then(work);
    this.turn = done.catch(() => undefined);
    return done;
  }

  /**
   * The key, made and kept in custody on the first import. With none kept
   * yet and `make` false it is null: nothing was ever imported here.
   */
  private async keyFor(make: boolean): Promise<Buffer | null | BrowserImportHold> {
    if (!this.custody) return "no-key";
    if (!this.windowOnly) return "shared";
    if (this.key) return this.key;
    const read = await this.custody.read("root");
    if (read.kind === "value") {
      if (read.bytes.length !== KEY_BYTES) return "locked";
      this.key = read.bytes;
      return this.key;
    }
    if (read.kind !== "absent") return "locked";
    if (!make) return null;
    const made = randomBytes(KEY_BYTES);
    // An unknown write outcome throws; the next import reads custody again.
    if ((await this.custody.write("root", made)) !== "stored") return "locked";
    this.key = made;
    return made;
  }

  /**
   * The kept entries, read once. A file no key opens - its key gone, or not
   * sealed - keeps nothing, and the next import replaces it.
   */
  private async open(): Promise<Opened> {
    if (!this.custody) return { ok: false, held: "no-key" };
    if (!this.windowOnly) return { ok: false, held: "shared" };
    if (this.kept) return { ok: true, kept: this.kept };
    const key = await this.keyFor(false);
    if (typeof key === "string") return { ok: false, held: key };
    let text: string | null = null;
    try {
      text = readFileSync(this.file, "utf8");
    } catch {
      // No file yet, or one that cannot be read: nothing is imported.
    }
    this.kept = (key && text !== null && unseal(key, text)) || EMPTY;
    return { ok: true, kept: this.kept };
  }

  /** Writes beside the file and then takes its name, so a failed write leaves the last one whole. */
  private async write(kept: Kept): Promise<"written" | "held" | "save-failed"> {
    const key = await this.keyFor(true);
    if (!key || typeof key === "string") return "held";
    const temp = `${this.file}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      // Parsed as the next read parses it, so a value JSON cannot hold never costs the earlier imports.
      writeFileSync(temp, seal(key, fileSchema.parse(kept)), { mode: 0o600 });
      renameSync(temp, this.file);
    } catch {
      rmSync(temp, { force: true });
      return "save-failed";
    }
    this.kept = kept;
    return "written";
  }
}

/** Each import, newest first, with what it alone added. */
function listed(kept: Kept): BrowserImportBatch[] {
  return kept.batches
    .map((batch) => {
      const added: BrowserImportBatch["added"] = {};
      for (const entry of kept.entries) {
        if (entry.batches[0] === batch.id) added[entry.kind] = (added[entry.kind] ?? 0) + 1;
      }
      return { ...batch, added };
    })
    .reverse();
}

/**
 * Settings' and the address field's channels over the imports, all answered
 * at the home for this computer's window alone. Where this computer keeps no
 * task browsers nothing is `available` and nothing is read or kept.
 */
export function browserImportChannels(store: () => BrowserImports | undefined) {
  const none: BrowserImportsView = { available: false, batches: [] };
  return {
    "inf:browser:imports": async (): Promise<BrowserImportsView> => (await store()?.view()) ?? none,
    "inf:browser:imports:preview": async (
      request: BrowserImportPreviewRequest,
    ): Promise<BrowserImportPreviewAnswer> =>
      (await store()?.preview(request)) ?? { ok: false, reason: "gone" },
    "inf:browser:imports:cancel": (id: string): null => {
      store()?.cancel(id);
      return null;
    },
    "inf:browser:imports:import": async (
      request: BrowserImportRequest,
    ): Promise<BrowserImportAnswer> =>
      (await store()?.import(request)) ?? { ok: false, reason: "gone" },
    "inf:browser:imports:remove": async (id: string): Promise<BrowserImportsView> =>
      (await store()?.remove(id)) ?? none,
    "inf:browser:imports:remove-all": async (): Promise<BrowserImportsView> =>
      (await store()?.removeAll()) ?? none,
    "inf:browser:imports:suggest": async (typed: string): Promise<BrowserImportSuggestion[]> =>
      (await store()?.suggest(typed)) ?? [],
  };
}
