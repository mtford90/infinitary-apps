import { z } from "zod";
import * as m from "./i18n/messages.generated.ts";

/**
 * The plain http addresses a person trusts desktop card links to open, beyond
 * this computer's own (docs/ui-plugins.md, "Trusted addresses"). Each is one
 * origin, so scheme, hostname and port all match exactly: no wildcard, no
 * suffix, no other port. This computer keeps the list; it starts empty.
 */
export const trustedOriginsSchema = z.array(z.string().min(1).max(4096));

/** An add answered: the list as it now stands, or nothing changed because the entry names no origin. */
export const trustedOriginAddSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), origins: trustedOriginsSchema }),
  z.object({ ok: z.literal(false) }),
]);
export type TrustedOriginAdd = z.infer<typeof trustedOriginAddSchema>;

/**
 * The origin an entry names, or null. A whole pasted address keeps only its
 * origin. The URL parser accepts `*` and a leading dot in a hostname, so both
 * are refused here rather than saved as names that would never match.
 */
export function trustedOriginOf(entry: string): string | null {
  let url: URL;
  try {
    url = new URL(entry.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || url.username || url.password) return null;
  if (url.hostname.includes("*") || url.hostname.startsWith(".")) return null;
  return url.origin;
}

export const TRUSTED_ORIGIN_WORDS = {
  get title() {
    return m.settingsCardLinksTitle();
  },
  get lead() {
    return m.settingsCardLinksLead();
  },
  get empty() {
    return m.settingsCardLinksEmpty();
  },
  /** An entry is one exact origin, so no row ever covers more names. */
  suffix: "",
  get open() {
    return m.settingsCardLinksOpen();
  },
  get openLabel() {
    return m.settingsCardLinksOpenLabel();
  },
  get field() {
    return m.settingsCardLinksField();
  },
  /** An example address, never translated. */
  placeholder: "http://wiki.example:8080", // i18n-exempt: a code sample of an address
  get hint() {
    return m.settingsCardLinksHint();
  },
  get add() {
    return m.settingsCardLinksAdd();
  },
  get cancel() {
    return m.settingsCardLinksCancel();
  },
  get remove() {
    return m.settingsCardLinksRemove();
  },
  get refused() {
    return m.settingsCardLinksRefused();
  },
  get failed() {
    return m.settingsCardLinksFailed();
  },
};
