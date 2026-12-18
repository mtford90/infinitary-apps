import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { CHROME_BOOKMARKS, zipOf } from "../../../tests/helpers/browserExports";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { bundleImportReader } from "../../../tests/helpers/importReaderBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HostChildSpawner } from "../host";
import { forkChildProcess } from "../sql/forkChildProcess";
import { BrowserImports } from "./browserImports";

/**
 * A large export is parsed in a process of its own, so Cancel can end it and
 * the core's thread never waits on it. The store reads through the real reader entry,
 * bundled as the app bundles it, so each read is a process the count shows,
 * and Cancel ends that process.
 */

let entry: string;

beforeAll(async () => {
  entry = await bundleImportReader();
}, 60_000);

/** The real reader process, counting each start and each exit. */
function counted(): {
  spawner: HostChildSpawner;
  started: () => number;
  spawned: Promise<void>;
  exited: Promise<void>;
} {
  const real = forkChildProcess(entry);
  let started = 0;
  let spawn: () => void = () => {};
  let exit: () => void = () => {};
  const spawned = new Promise<void>((resolve) => {
    spawn = resolve;
  });
  const exited = new Promise<void>((resolve) => {
    exit = resolve;
  });
  return {
    spawner: {
      spawn: () => {
        started += 1;
        const child = real.spawn();
        child.onExit(() => exit());
        spawn();
        return child;
      },
    },
    started: () => started,
    spawned,
    exited,
  };
}

describe("reading an export in a process of its own", () => {
  it("previews and imports a bookmarks file read there", async () => {
    const dir = scratchDir("infinitary-import-reader-");
    const { spawner, started, exited } = counted();
    const imports = new BrowserImports(join(dir, "imports.json"), {
      reader: spawner,
      key: disposableCustody(),
      windowOnly: true,
    });
    const path = join(dir, "bookmarks.html");
    writeFileSync(path, CHROME_BOOKMARKS);
    const answer = await imports.preview({ id: "one", source: "chrome", path });
    if (!answer.ok) throw new Error(`no preview: ${answer.reason}`);
    expect(answer.preview.categories).toMatchObject([
      { category: "bookmarks", adds: 4, already: 0, skipped: 1 },
    ]);
    expect(started()).toBe(1);
    // Its answer given, the process is stopped.
    await exited;
    expect(await imports.import({ id: "one", categories: ["bookmarks"] })).toMatchObject({
      ok: true,
      counts: { bookmarks: { added: 4 } },
    });
  });

  it("ends the process when Cancel comes while it reads, and keeps no preview", async () => {
    const dir = scratchDir("infinitary-import-reader-");
    const { spawner, started, spawned, exited } = counted();
    const imports = new BrowserImports(join(dir, "imports.json"), {
      reader: spawner,
      key: disposableCustody(),
      windowOnly: true,
    });
    const items: string[] = [];
    for (let index = 0; index < 200_000; index++)
      items.push(`{"url":"https://example.org/page/${index}","visits_count":1}`);
    const path = join(dir, "Safari Export.zip");
    writeFileSync(
      path,
      zipOf([
        {
          name: "Safari Export/History.json",
          text: `{"metadata":{"browser_name":"Safari","data_type":"history"},"history":[${items.join(",")}]}`,
        },
      ]),
    );
    const reading = imports.preview({ id: "big", source: "safari", path });
    // The order is sent in the same turn the process starts; its answer cannot arrive before this one.
    await spawned;
    expect(started()).toBe(1);
    imports.cancel("big");
    expect(await reading).toEqual({ ok: false, reason: "cancelled" });
    await exited;
    expect(await imports.import({ id: "big", categories: ["history"] })).toEqual({
      ok: false,
      reason: "gone",
    });
  });
});
