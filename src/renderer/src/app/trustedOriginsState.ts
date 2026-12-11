import { useSyncExternalStore } from "react";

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
