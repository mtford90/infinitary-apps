import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writePrivate } from "@core/devices/identity";
import {
  type TrustedOriginAdd,
  trustedOriginOf,
  trustedOriginsSchema,
} from "@shared/trustedOrigins";

/**
 * This computer's trusted card-link origins, in one file of its own, whichever
 * first mate its window follows: the browser that opens them is this
 * computer's. The one writer of that file. A file that cannot be read trusts
 * nothing, and the next change saves over it.
 */
export class TrustedOriginStore {
  private value: readonly string[];
  private readonly listeners = new Set<(origins: string[]) => void>();

  constructor(private readonly path: string) {
    this.value = read(path);
  }

  current(): string[] {
    return [...this.value];
  }

  add(entry: string): TrustedOriginAdd {
    const origin = trustedOriginOf(entry);
    if (!origin) return { ok: false };
    if (!this.value.includes(origin)) this.save([...this.value, origin]);
    return { ok: true, origins: this.current() };
  }

  remove(origin: string): string[] {
    if (this.value.includes(origin)) this.save(this.value.filter((kept) => kept !== origin));
    return this.current();
  }

  subscribe(listener: (origins: string[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Written before it counts: a removal that could not be saved must not read as done. */
  private save(next: readonly string[]): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writePrivate(this.path, JSON.stringify(next));
    this.value = next;
    for (const listener of this.listeners) listener(this.current());
  }
}

/** Only an entry kept exactly as `trustedOriginOf` writes it counts. */
function read(path: string): string[] {
  try {
    const saved = trustedOriginsSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    return saved.filter((entry) => trustedOriginOf(entry) === entry);
  } catch {
    return [];
  }
}
