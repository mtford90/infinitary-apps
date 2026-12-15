import { z } from "zod";

/**
 * Browser data the captain imports on this computer (docs/task-browser.md,
 * "Imported bookmarks and history"): bookmarks and history from another
 * browser's own export files, kept by the home and read only by this
 * computer's window, where they become the address field's suggestions.
 * No paired view, phone, crewmate or task record reads them.
 */

/**
 * Every category the import flow knows. Bookmarks and history import from
 * export files; cookies and extensions are listed so the flow can say
 * plainly they are not available yet, and each joins `IMPORTABLE` only once
 * a verified way to bring it over is built.
 */
const BROWSER_IMPORT_CATEGORIES = ["bookmarks", "history", "cookies", "extensions"] as const;
export type BrowserImportCategory = (typeof BROWSER_IMPORT_CATEGORIES)[number];

/** The categories this build imports. */
export const IMPORTABLE = [
  "bookmarks",
  "history",
] as const satisfies readonly BrowserImportCategory[];
export type ImportableCategory = (typeof IMPORTABLE)[number];
export const importableCategorySchema = z.enum(IMPORTABLE);

function isImportable(category: BrowserImportCategory): category is ImportableCategory {
  return (IMPORTABLE as readonly string[]).includes(category);
}

/** The browsers the flow names, each with what its own export files carry. */
export const BROWSER_IMPORT_SOURCES = [
  "safari",
  "chrome",
  "edge",
  "firefox",
  "zen",
  "other",
] as const;
export type BrowserImportSource = (typeof BROWSER_IMPORT_SOURCES)[number];
export const browserImportSourceSchema = z.enum(BROWSER_IMPORT_SOURCES);

/**
 * How a source stands for one category: `export`, its own export file
 * carries it; `no-export`, the browser writes no file that holds it, and
 * reading its profile is not offered; `not-yet`, no verified way to bring it
 * over is built.
 */
type CategorySupport = "export" | "no-export" | "not-yet";

export function categorySupport(
  source: BrowserImportSource,
  category: BrowserImportCategory,
): CategorySupport {
  if (!isImportable(category)) return "not-yet";
  if (category === "bookmarks") return "export";
  // Safari alone exports its history to a file (File > Export Browsing Data to File).
  return source === "safari" ? "export" : "no-export";
}

/**
 * Data an export may hold that is never imported: Safari's export ZIP
 * carries saved passwords and payment cards beside bookmarks and history.
 */
const NEVER_IMPORTED = ["passwords", "payment-cards"] as const;
export type NeverImported = (typeof NEVER_IMPORTED)[number];

const sampleSchema = z.strictObject({
  title: z.string().max(500),
  url: z.string().max(2048),
});

/** One importable category in a preview: what an import would add, keep and skip. */
const previewCategorySchema = z.strictObject({
  category: importableCategorySchema,
  /** Entries this file holds that the import would add. */
  adds: z.number().int().nonnegative(),
  /** Entries already imported, which stay as they are. */
  already: z.number().int().nonnegative(),
  /** Entries that are not web addresses, or that could not be read. */
  skipped: z.number().int().nonnegative(),
  samples: z.array(sampleSchema).max(5),
});

const browserImportPreviewSchema = z.strictObject({
  id: z.string().min(1).max(64),
  source: browserImportSourceSchema,
  /** The chosen file's own name, without its folder. */
  file: z.string().max(255),
  categories: z.array(previewCategorySchema),
  /** Categories the file holds that this build does not import yet. */
  notYet: z.array(z.enum(BROWSER_IMPORT_CATEGORIES)),
  /** What the file holds that is never read, such as Safari's saved passwords. */
  neverImported: z.array(z.enum(NEVER_IMPORTED)),
});
export type BrowserImportPreview = z.infer<typeof browserImportPreviewSchema>;

/**
 * Why a file gave no preview or an import wrote nothing: `unreadable`, not
 * a bookmarks file or a Safari export; `empty`, one with no web addresses;
 * `too-large`, over the size the import reads; `payment-cards`, a Safari
 * payment cards file, which is never imported; `not-safari`, history,
 * which only Safari exports, in a file picked as another browser's;
 * `held`, nowhere here keeps the import's key (`BrowserImportHold`);
 * `cancelled`, the captain stopped it; `gone`, the preview is no longer
 * kept; `full`, the import would pass the number of entries this computer
 * keeps; `save-failed`, the entries could not be written, which Try again
 * repeats safely.
 */
const BROWSER_IMPORT_REFUSALS = [
  "unreadable",
  "empty",
  "too-large",
  "payment-cards",
  "not-safari",
  "held",
  "cancelled",
  "gone",
  "full",
  "save-failed",
] as const;
export type BrowserImportRefusal = (typeof BROWSER_IMPORT_REFUSALS)[number];
const refusalSchema = z.strictObject({
  ok: z.literal(false),
  reason: z.enum(BROWSER_IMPORT_REFUSALS),
});

export const browserImportPreviewRequestSchema = z.strictObject({
  /** The window's own name for this preview, so Cancel can stop it while the file is read. */
  id: z.string().min(1).max(64),
  source: browserImportSourceSchema,
  path: z.string().min(1).max(4096),
});
export type BrowserImportPreviewRequest = z.infer<typeof browserImportPreviewRequestSchema>;

export const browserImportPreviewAnswerSchema = z.union([
  z.strictObject({ ok: z.literal(true), preview: browserImportPreviewSchema }),
  refusalSchema,
]);
export type BrowserImportPreviewAnswer = z.infer<typeof browserImportPreviewAnswerSchema>;

export const browserImportRequestSchema = z.strictObject({
  id: z.string().min(1).max(64),
  categories: z.array(importableCategorySchema).min(1).max(IMPORTABLE.length),
});
export type BrowserImportRequest = z.infer<typeof browserImportRequestSchema>;

const countsSchema = z.strictObject({
  added: z.number().int().nonnegative(),
  already: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});

export const browserImportAnswerSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    batch: z.string().min(1).max(64),
    counts: z.partialRecord(importableCategorySchema, countsSchema),
  }),
  refusalSchema,
]);
export type BrowserImportAnswer = z.infer<typeof browserImportAnswerSchema>;

/** One import as Settings lists it, with what it alone added. */
const batchSchema = z.strictObject({
  id: z.string().min(1).max(64),
  source: browserImportSourceSchema,
  file: z.string().max(255),
  at: z.number().int().nonnegative(),
  added: z.partialRecord(importableCategorySchema, z.number().int().nonnegative()),
});
export type BrowserImportBatch = z.infer<typeof batchSchema>;

/**
 * Why the import reads and keeps nothing here: `no-key`, this computer has
 * no store only the app can read for the key that seals the imports (a Mac
 * keeps it in its Keychain; Linux and Windows hand their stores to any
 * program of the same person, an agent's shell included); `shared`, the
 * home's connection answers the import's channels to any program of the
 * same person, not to this computer's window alone, so a sealed store would
 * still hand its entries to an agent's shell; `locked`, the Keychain did
 * not hand the app its key just now.
 */
const BROWSER_IMPORT_HOLDS = ["no-key", "shared", "locked"] as const;
export type BrowserImportHold = (typeof BROWSER_IMPORT_HOLDS)[number];

export const browserImportsViewSchema = z.strictObject({
  /** False where this computer keeps no task browsers, so nothing could use the entries. */
  available: z.boolean(),
  held: z.enum(BROWSER_IMPORT_HOLDS).optional(),
  batches: z.array(batchSchema),
});
export type BrowserImportsView = z.infer<typeof browserImportsViewSchema>;

export const browserImportSuggestionSchema = z.strictObject({
  url: z.string().max(2048),
  title: z.string().max(500),
  kind: importableCategorySchema,
});
export type BrowserImportSuggestion = z.infer<typeof browserImportSuggestionSchema>;

/** The most suggestions the address field lists at once. */
export const SUGGESTIONS_SHOWN = 6;
