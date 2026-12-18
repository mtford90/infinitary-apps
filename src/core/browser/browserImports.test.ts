import { createDecipheriv } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserImportPreview, ImportableCategory } from "@shared/browserImports";
import { describe, expect, it } from "vitest";
import {
  CHROME_BOOKMARKS,
  FIREFOX_BOOKMARKS,
  PLANTED_CARD,
  PLANTED_PASSWORD,
  SAFARI_HISTORY,
  SAFARI_PAYMENT_CARDS,
  safariExportZip,
  zipOf,
} from "../../../tests/helpers/browserExports";
import {
  type DisposableCustody,
  disposableCustody,
} from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { BrowserImports } from "./browserImports";

/**
 * The guided browser data import (INFI-8's approved plan, part 2, with the
 * captain's exports-only answer; docs/task-browser.md, "Imported bookmarks
 * and history"): bookmarks and Safari history from export files the captain
 * chose, previewed before anything is kept, kept once per address, removed
 * one import at a time, and never a password, payment card or extension.
 */

/** The file's entries as the store sealed them, opened with the key custody holds. */
function opened(file: string, key: DisposableCustody): string {
  const sealed = JSON.parse(readFileSync(file, "utf8")) as {
    iv: string;
    tag: string;
    data: string;
  };
  const secret = key.slots.get("root");
  if (!secret) throw new Error("custody holds no key");
  const decipher = createDecipheriv("aes-256-gcm", secret, Buffer.from(sealed.iv, "base64"));
  decipher.setAAD(Buffer.from("infinitary browser imports 1"));
  decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(sealed.data, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

function world() {
  const dir = scratchDir("browser-imports-");
  const store = join(dir, "kept", "browser-imports.json");
  // A stand-in for the Mac Keychain item only the app reads.
  const key = disposableCustody();
  // A home that answers the import to the window alone, as no app is yet.
  const imports = new BrowserImports(store, {
    now: () => 1_734_300_000_000,
    key,
    windowOnly: true,
  });
  let n = 0;
  const file = (name: string, data: string | Buffer): string => {
    const path = join(dir, name);
    writeFileSync(path, data);
    return path;
  };
  const preview = async (path: string, source: BrowserImportPreview["source"] = "chrome") => {
    const id = `preview-${++n}`;
    return { id, answer: await imports.preview({ id, source, path }) };
  };
  const previewed = async (path: string, source?: BrowserImportPreview["source"]) => {
    const { answer } = await preview(path, source);
    if (!answer.ok) throw new Error(`no preview: ${answer.reason}`);
    return answer.preview;
  };
  const kept = (): string => (existsSync(store) ? opened(store, key) : "");
  const raw = (): string => (existsSync(store) ? readFileSync(store, "utf8") : "");
  return { dir, store, key, imports, file, preview, previewed, kept, raw };
}

const category = (preview: BrowserImportPreview, name: ImportableCategory) =>
  preview.categories.find((one) => one.category === name);

describe("previewing an export", () => {
  it("counts a Chrome bookmarks file's web addresses, skips a bookmarklet, and writes nothing", async () => {
    const at = world();
    const preview = await at.previewed(at.file("bookmarks_15_12_2026.html", CHROME_BOOKMARKS));
    expect(preview.file).toBe("bookmarks_15_12_2026.html");
    // Five links, one of them Hacker News twice and one a javascript: bookmarklet.
    expect(category(preview, "bookmarks")).toMatchObject({ adds: 4, already: 0, skipped: 1 });
    expect(category(preview, "history")).toBeUndefined();
    expect(category(preview, "bookmarks")?.samples).toContainEqual({
      title: "BBC Weather & forecasts",
      url: "https://www.bbc.co.uk/weather?area=london&units=c",
    });
    expect(preview.notYet).toEqual([]);
    expect(preview.neverImported).toEqual([]);
    expect(at.kept()).toBe("");
  });

  it("drops a password written into a bookmarked address and skips Firefox's smart folders", async () => {
    const at = world();
    const preview = await at.previewed(at.file("bookmarks.html", FIREFOX_BOOKMARKS), "firefox");
    // place:, and the one that is not an address at all.
    expect(category(preview, "bookmarks")).toMatchObject({ adds: 3, skipped: 2 });
    const imported = await at.imports.import({ id: preview.id, categories: ["bookmarks"] });
    expect(imported.ok).toBe(true);
    expect(at.kept()).not.toContain(PLANTED_PASSWORD);
    expect(await at.imports.suggest("feeds")).toEqual([
      { url: "https://feeds.example.org/private.xml", title: "Private feed", kind: "bookmarks" },
    ]);
    expect((await at.imports.suggest("ブラウザ"))[0]?.url).toBe(
      "https://ja.wikipedia.org/wiki/%E3%83%96%E3%83%A9%E3%82%A6%E3%82%B6",
    );
  });

  it("reads Safari's export ZIP by its contents and never keeps a password, card or extension", async () => {
    const at = world();
    const preview = await at.previewed(at.file("Safari Export.zip", safariExportZip()), "safari");
    // The Reading List counts with the bookmarks.
    expect(category(preview, "bookmarks")).toMatchObject({ adds: 3, skipped: 0 });
    // http://github.com/ redirected to https://github.com/; the file: address is not a website.
    expect(category(preview, "history")).toMatchObject({ adds: 4, skipped: 1 });
    expect(preview.notYet).toEqual(["extensions"]);
    expect(preview.neverImported.sort()).toEqual(["passwords", "payment-cards"]);

    const imported = await at.imports.import({
      id: preview.id,
      categories: ["bookmarks", "history"],
    });
    expect(imported).toMatchObject({
      ok: true,
      counts: {
        bookmarks: { added: 3, already: 0, skipped: 0 },
        history: { added: 4, already: 0, skipped: 1 },
      },
    });
    const kept = at.kept();
    expect(kept).toContain("https://www.theguardian.com/uk");
    for (const never of [PLANTED_PASSWORD, PLANTED_CARD, "someone@example.org", "1Password"])
      expect(kept).not.toContain(never);
  });

  it("imports only the categories the captain ticked", async () => {
    const at = world();
    const preview = await at.previewed(at.file("Safari Export.zip", safariExportZip()), "safari");
    await at.imports.import({ id: preview.id, categories: ["history"] });
    expect(await at.imports.suggest("apple")).toEqual([]);
    expect(await at.imports.suggest("guardian")).toHaveLength(1);
  });

  it("reads Safari's History.json chosen on its own", async () => {
    const at = world();
    const preview = await at.previewed(at.file("History.json", SAFARI_HISTORY), "safari");
    expect(preview.categories.map((one) => one.category)).toEqual(["history"]);
    expect(category(preview, "history")?.samples[0]).toEqual({
      title: "Sourdough - Wikipedia",
      url: "https://en.wikipedia.org/wiki/Sourdough",
    });
  });

  // A quoted address may hold ">", and a title any named character reference.
  it("reads a quoted address holding a greater-than sign and a title's named characters", async () => {
    const at = world();
    const bookmarks = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
    <DT><A HREF="https://tides.example.org/table?from=1>2" ADD_DATE="1733900000">Caf&eacute; &amp; tides &ndash; Porthleven</A>
</DL><p>
`;
    const preview = await at.previewed(at.file("bookmarks.html", bookmarks), "firefox");
    expect(category(preview, "bookmarks")?.samples).toEqual([
      { title: "Café & tides – Porthleven", url: "https://tides.example.org/table?from=1%3E2" },
    ]);
  });
});

describe("a file the import cannot use", () => {
  it("names why and writes nothing", async () => {
    const at = world();
    const cases: [string, string | Buffer, string][] = [
      ["photo.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]), "unreadable"],
      ["empty.html", "", "unreadable"],
      [
        "page.html",
        "<!doctype html><title>Not bookmarks</title><a href='https://a.example/'>a</a>",
        "unreadable",
      ],
      ["truncated.zip", safariExportZip().subarray(0, 900), "unreadable"],
      ["other.json", JSON.stringify({ history: [{ url: "https://a.example/" }] }), "unreadable"],
      ["broken.json", '{"metadata":{"data_type":"history"},"history":[{"url":', "unreadable"],
      ["PaymentCards.json", SAFARI_PAYMENT_CARDS, "payment-cards"],
      ["no-links.html", "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p></DL>", "empty"],
      [
        "passwords-only.zip",
        zipOf([{ name: "Passwords.csv", text: `a,b\nc,${PLANTED_PASSWORD}` }]),
        "empty",
      ],
    ];
    for (const [name, data, reason] of cases) {
      const { answer } = await at.preview(at.file(name, data));
      expect(answer, name).toEqual({ ok: false, reason });
    }
    const { answer } = await at.preview(join(at.dir, "nowhere.html"));
    expect(answer).toEqual({ ok: false, reason: "unreadable" });
    expect(at.kept()).toBe("");
  });

  // Only Safari writes these files, so another browser picked is a mistake to correct.
  it("asks for Safari when another browser is picked for Safari's history", async () => {
    const at = world();
    const zip = at.file("Safari Export.zip", safariExportZip());
    const history = at.file("History.json", SAFARI_HISTORY);
    for (const source of ["chrome", "edge", "firefox", "zen", "other"] as const) {
      expect((await at.preview(zip, source)).answer, source).toEqual({
        ok: false,
        reason: "not-safari",
      });
      expect((await at.preview(history, source)).answer, source).toEqual({
        ok: false,
        reason: "not-safari",
      });
    }
    expect((await at.preview(zip, "safari")).answer.ok).toBe(true);
    // A bookmarks file is the same format from every browser.
    expect((await at.preview(at.file("b.html", CHROME_BOOKMARKS), "safari")).answer.ok).toBe(true);
    expect(at.kept()).toBe("");
  });
});

describe("history's numbers", () => {
  // JSON reads 1e400 as Infinity, which a saved file writes as null.
  it("drops a count or time past what the store keeps exactly, and a restart keeps every import", async () => {
    const at = world();
    const bookmarks = await at.previewed(at.file("bookmarks.html", CHROME_BOOKMARKS));
    await at.imports.import({ id: bookmarks.id, categories: ["bookmarks"] });
    const most = Number.MAX_SAFE_INTEGER;
    const history = `{"metadata":{"browser_name":"Safari","data_type":"history","schema_version":1},
"history":[
{"url":"https://tides.example.org/","title":"Tides","time_usec":1e400,"visits_count":1e400},
{"url":"https://surf.example.org/","title":"Surf","time_usec":1734100000000000,"visits_count":${most}},
{"url":"https://surf.example.org/","title":"Surf","time_usec":1734100000100000,"visits_count":${most}}
]}`;
    const preview = await at.previewed(at.file("History.json", history), "safari");
    expect(category(preview, "history")).toMatchObject({ adds: 2, skipped: 0 });
    await at.imports.import({ id: preview.id, categories: ["history"] });

    const kept = JSON.parse(at.kept()) as {
      entries: { url: string; visits?: number; at?: number }[];
    };
    const tides = kept.entries.find((one) => one.url === "https://tides.example.org/");
    expect(tides).not.toHaveProperty("visits");
    expect(tides).not.toHaveProperty("at");
    const surf = kept.entries.find((one) => one.url === "https://surf.example.org/");
    expect(surf).toMatchObject({ visits: most, at: 1_734_100_000_100 });

    const again = new BrowserImports(at.store, { key: at.key, windowOnly: true });
    expect((await again.view()).batches.map((batch) => batch.file)).toEqual([
      "History.json",
      "bookmarks.html",
    ]);
  });
});

describe("a large export", () => {
  // A list this long passed as a call's arguments overflows the stack.
  it("keeps the newest 100,000 history entries of a 200,000-entry Safari export and counts the rest as skipped", async () => {
    const at = world();
    const items: string[] = [];
    for (let index = 0; index < 200_000; index++)
      items.push(
        `{"url":"https://example.org/page/${index}","time_usec":${1_700_000_000_000_000 + index * 1_000_000},"visits_count":1}`,
      );
    const history = `{"metadata":{"browser_name":"Safari","data_type":"history","schema_version":1},"history":[${items.join(",")}]}`;
    const zip = at.file(
      "Safari Export.zip",
      zipOf([{ name: "Safari Export/History.json", text: history }]),
    );
    const preview = await at.previewed(zip, "safari");
    expect(category(preview, "history")).toMatchObject({ adds: 100_000, skipped: 100_000 });
    expect(category(preview, "history")?.samples[0]?.url).toBe("https://example.org/page/199999");
  }, 60_000);
});

describe("importing again", () => {
  it("keeps each address once, and a second import of the same file adds nothing", async () => {
    const at = world();
    const path = at.file("bookmarks.html", CHROME_BOOKMARKS);
    const first = await at.previewed(path);
    expect(await at.imports.import({ id: first.id, categories: ["bookmarks"] })).toMatchObject({
      counts: { bookmarks: { added: 4, already: 0 } },
    });
    const second = await at.previewed(path);
    expect(category(second, "bookmarks")).toMatchObject({ adds: 0, already: 4 });
    expect(await at.imports.import({ id: second.id, categories: ["bookmarks"] })).toMatchObject({
      counts: { bookmarks: { added: 0, already: 4 } },
    });
    const kept = JSON.parse(at.kept()) as { entries: unknown[]; batches: unknown[] };
    expect(kept.entries).toHaveLength(4);
    expect(kept.batches).toHaveLength(2);
    expect(await at.imports.suggest("news.y")).toEqual([
      { url: "https://news.ycombinator.com/", title: "Hacker News", kind: "bookmarks" },
    ]);
  });

  it("suggests an address that is both a bookmark and history once, as the bookmark", async () => {
    const at = world();
    const preview = await at.previewed(at.file("Safari Export.zip", safariExportZip()), "safari");
    await at.imports.import({ id: preview.id, categories: ["bookmarks", "history"] });
    expect(await at.imports.suggest("github")).toEqual([
      { url: "https://github.com/", title: "GitHub", kind: "bookmarks" },
      { url: "http://github.com/", title: "", kind: "history" },
    ]);
  });
});

describe("cancelling", () => {
  it("lets a preview go: its import is refused and nothing is written", async () => {
    const at = world();
    const preview = await at.previewed(at.file("bookmarks.html", CHROME_BOOKMARKS));
    at.imports.cancel(preview.id);
    expect(await at.imports.import({ id: preview.id, categories: ["bookmarks"] })).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(at.kept()).toBe("");
  });

  it("stops a file still being read", async () => {
    const at = world();
    const path = at.file("Safari Export.zip", safariExportZip());
    const reading = at.imports.preview({ id: "slow", source: "safari", path });
    at.imports.cancel("slow");
    expect(await reading).toEqual({ ok: false, reason: "cancelled" });
    expect(await at.imports.import({ id: "slow", categories: ["history"] })).toEqual({
      ok: false,
      reason: "gone",
    });
  });
});

describe("removing imports", () => {
  it("takes away what one import alone brought, keeps what another also brought, then everything", async () => {
    const at = world();
    const chrome = await at.previewed(at.file("chrome.html", CHROME_BOOKMARKS));
    const first = await at.imports.import({ id: chrome.id, categories: ["bookmarks"] });
    const shared = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
<DT><A HREF="https://news.ycombinator.com/" ADD_DATE="1733950000">Hacker News</A>
<DT><A HREF="https://lobste.rs/" ADD_DATE="1733950001">Lobsters</A>
</DL><p>`;
    const edge = await at.previewed(at.file("edge.html", shared), "edge");
    await at.imports.import({ id: edge.id, categories: ["bookmarks"] });
    if (!first.ok) throw new Error("first import failed");

    const listed = await at.imports.view();
    expect(listed.batches.map((batch) => [batch.source, batch.file, batch.added])).toEqual([
      ["edge", "edge.html", { bookmarks: 1 }],
      ["chrome", "chrome.html", { bookmarks: 4 }],
    ]);

    const after = await at.imports.remove(first.batch);
    expect(after.batches.map((batch) => batch.source)).toEqual(["edge"]);
    expect(await at.imports.suggest("news.y")).toHaveLength(1);
    expect(await at.imports.suggest("bbc")).toEqual([]);

    expect((await at.imports.removeAll()).batches).toEqual([]);
    expect(await at.imports.suggest("lobste")).toEqual([]);
    expect(existsSync(at.store)).toBe(false);
  });

  it("reads what an earlier run kept", async () => {
    const at = world();
    const preview = await at.previewed(at.file("bookmarks.html", CHROME_BOOKMARKS));
    await at.imports.import({ id: preview.id, categories: ["bookmarks"] });
    const again = new BrowserImports(at.store, { key: at.key, windowOnly: true });
    expect((await again.view()).batches).toHaveLength(1);
    expect((await again.suggest("mdn"))[0]?.url).toBe(
      "https://developer.mozilla.org/en-US/docs/Web/HTML",
    );
  });
});

describe("where the imports are kept", () => {
  // Import is held wherever a crewmate's shell, which runs as the same person, could read it,
  // and kept sealed with a Keychain key only the app reads.
  it("seals the file, makes one key for every import, and reads it back after a restart", async () => {
    const at = world();
    const zip = at.file("Safari Export.zip", safariExportZip());
    const first = await at.previewed(zip, "safari");
    await at.imports.import({ id: first.id, categories: ["bookmarks", "history"] });
    const second = await at.previewed(at.file("b.html", CHROME_BOOKMARKS));
    await at.imports.import({ id: second.id, categories: ["bookmarks"] });
    expect(at.key.writes).toEqual(["root"]);
    for (const plain of ["theguardian", "Sourdough", "developer.mozilla.org", "Hacker News"])
      expect(at.raw()).not.toContain(plain);
    expect(at.kept()).toContain("https://www.theguardian.com/uk");

    const again = new BrowserImports(at.store, { key: at.key, windowOnly: true });
    expect((await again.view()).batches.map((batch) => batch.file)).toEqual([
      "b.html",
      "Safari Export.zip",
    ]);
  });

  it("holds import where nothing keeps the key: it reads no export and writes nothing", async () => {
    const at = world();
    const held = new BrowserImports(at.store);
    expect(await held.view()).toEqual({ available: true, held: "no-key", batches: [] });
    const path = at.file("bookmarks.html", CHROME_BOOKMARKS);
    expect(await held.preview({ id: "p", source: "chrome", path })).toEqual({
      ok: false,
      reason: "held",
    });
    expect(await held.suggest("mdn")).toEqual([]);
    expect(existsSync(at.store)).toBe(false);
  });

  it("holds where any program of the person reaches the import as the window does, without asking custody", async () => {
    const at = world();
    const preview = await at.previewed(at.file("bookmarks.html", CHROME_BOOKMARKS));
    await at.imports.import({ id: preview.id, categories: ["bookmarks"] });
    const asked: string[] = [];
    const counted = {
      ...at.key,
      read: (slot: Parameters<typeof at.key.read>[0]) => {
        asked.push(slot);
        return at.key.read(slot);
      },
    };
    const shared = new BrowserImports(at.store, { key: counted });
    expect(await shared.view()).toEqual({ available: true, held: "shared", batches: [] });
    expect(await shared.suggest("mdn")).toEqual([]);
    const path = at.file("again.html", CHROME_BOOKMARKS);
    expect(await shared.preview({ id: "p", source: "chrome", path })).toEqual({
      ok: false,
      reason: "held",
    });
    expect(asked).toEqual([]);
    expect(at.kept()).toContain("developer.mozilla.org");
  });

  it("holds while the Keychain keeps the key locked, and opens once it hands it over", async () => {
    const at = world();
    const preview = await at.previewed(at.file("bookmarks.html", CHROME_BOOKMARKS));
    await at.imports.import({ id: preview.id, categories: ["bookmarks"] });
    at.key.state = "locked";
    const later = new BrowserImports(at.store, { key: at.key, windowOnly: true });
    expect(await later.view()).toEqual({ available: true, held: "locked", batches: [] });
    expect(await later.suggest("mdn")).toEqual([]);
    const path = at.file("again.html", CHROME_BOOKMARKS);
    expect(await later.preview({ id: "p", source: "chrome", path })).toEqual({
      ok: false,
      reason: "held",
    });
    at.key.state = "open";
    expect((await later.view()).batches).toHaveLength(1);
    expect(at.key.writes).toEqual(["root"]);
  });

  it("keeps nothing from a file whose key is gone, and the next import starts again", async () => {
    const at = world();
    const preview = await at.previewed(at.file("bookmarks.html", CHROME_BOOKMARKS));
    await at.imports.import({ id: preview.id, categories: ["bookmarks"] });
    at.key.slots.clear();
    const later = new BrowserImports(at.store, { key: at.key, windowOnly: true });
    expect(await later.view()).toEqual({ available: true, batches: [] });
    const path = at.file("edge.html", CHROME_BOOKMARKS);
    const answer = await later.preview({ id: "p", source: "edge", path });
    if (!answer.ok) throw new Error(`no preview: ${answer.reason}`);
    expect(await later.import({ id: "p", categories: ["bookmarks"] })).toMatchObject({
      ok: true,
      counts: { bookmarks: { added: 4, already: 0 } },
    });
    expect((await later.view()).batches.map((batch) => batch.source)).toEqual(["edge"]);
  });

  it("removes everything while the key is locked", async () => {
    const at = world();
    const preview = await at.previewed(at.file("bookmarks.html", CHROME_BOOKMARKS));
    await at.imports.import({ id: preview.id, categories: ["bookmarks"] });
    at.key.state = "locked";
    const later = new BrowserImports(at.store, { key: at.key, windowOnly: true });
    await later.removeAll();
    expect(existsSync(at.store)).toBe(false);
  });
});

describe("a save that fails", () => {
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "keeps nothing, keeps the preview, and Try again imports it once",
    async () => {
      const at = world();
      const preview = await at.previewed(at.file("bookmarks.html", CHROME_BOOKMARKS));
      const folder = join(at.dir, "kept");
      mkdirSync(folder);
      chmodSync(folder, 0o500);
      try {
        expect(await at.imports.import({ id: preview.id, categories: ["bookmarks"] })).toEqual({
          ok: false,
          reason: "save-failed",
        });
        expect((await at.imports.view()).batches).toEqual([]);
      } finally {
        chmodSync(folder, 0o700);
      }
      expect(await at.imports.import({ id: preview.id, categories: ["bookmarks"] })).toMatchObject({
        ok: true,
        counts: { bookmarks: { added: 4 } },
      });
      expect((JSON.parse(at.kept()) as { entries: unknown[] }).entries).toHaveLength(4);
    },
  );
});

describe("suggestions", () => {
  it("puts a site that starts with what was typed, then a title, then one that only mentions it", async () => {
    const at = world();
    // Weakest first and newest first, so neither the file's order nor its dates can pass for the ranking.
    const bookmarks = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><A HREF="https://github.com/topics/docs" ADD_DATE="1733900032">Topics on GitHub</A>
    <DT><A HREF="https://developer.mozilla.org/en-US/docs/Web" ADD_DATE="1733900031">MDN Web Docs</A>
    <DT><A HREF="https://docs.python.org/3/" ADD_DATE="1733900030">3.13 Documentation</A>
    <DT><A HREF="https://news.ycombinator.com/" ADD_DATE="1733900033">Hacker News</A>
</DL><p>
`;
    const preview = await at.previewed(at.file("bookmarks.html", bookmarks));
    await at.imports.import({ id: preview.id, categories: ["bookmarks"] });
    // docs.python.org starts with "docs"; "MDN Web Docs" has it as a word; the GitHub topic only in its address.
    expect((await at.imports.suggest("docs")).map((one) => one.url)).toEqual([
      "https://docs.python.org/3/",
      "https://developer.mozilla.org/en-US/docs/Web",
      "https://github.com/topics/docs",
    ]);
    expect(await at.imports.suggest("  ")).toEqual([]);
  });
});
