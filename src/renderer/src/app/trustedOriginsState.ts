import { cardBodyHtml } from "@shared/cardBodyMarkup";
import { isSafeCardHref, splitCardBodyUrls } from "@shared/linkify";
import { useMemo, useSyncExternalStore } from "react";

/**
 * The http origins card links may open on this computer, as the main process
 * last said them (docs/ui-plugins.md, "Trusted addresses"). Until the first
 * reading arrives, none.
 */

let current: readonly string[] = [];
let following = false;
const listeners = new Set<() => void>();

function take(origins: readonly string[]): void {
  current = origins;
  for (const listener of listeners) listener();
}

function follow(): void {
  // A page with no main process to ask (a component test) trusts nothing.
  if (following || typeof window === "undefined" || !window.infinitary?.app?.onTrustedOrigins)
    return;
  following = true;
  window.infinitary.app.onTrustedOrigins(take);
  void window.infinitary.app
    .trustedOrigins()
    .then(take)
    .catch(() => {});
}

export function trustedOrigins(): readonly string[] {
  follow();
  return current;
}

function subscribe(listener: () => void): () => void {
  follow();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTrustedOrigins(): readonly string[] {
  return useSyncExternalStore(subscribe, trustedOrigins, trustedOrigins);
}

/**
 * The addresses a card's body writes that open only because their origin is
 * trusted. A card's frame is told these and never the list, which its scripts
 * could read. It reads the markup the card draws, so a plain-text body's
 * words stay literal, in a template, whose contents run and load nothing.
 */
export function trustedAddressesIn(body: string, origins: readonly string[]): string[] {
  if (origins.length === 0) return [];
  const page = document.createElement("template");
  page.innerHTML = cardBodyHtml(body);
  const walker = document.createTreeWalker(page.content, NodeFilter.SHOW_TEXT);
  const found = new Set<string>();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest("script, style")) continue;
    for (const part of splitCardBodyUrls(node.nodeValue ?? "", origins))
      if (part.type === "url" && !isSafeCardHref(part.value)) found.add(part.value);
  }
  return [...found];
}

export function useTrustedAddresses(body: string): string[] {
  const origins = useTrustedOrigins();
  return useMemo(() => trustedAddressesIn(body, origins), [body, origins]);
}
