import type { WebContents } from "electron";
import type { BrowserPolicy } from "../host/pagePolicy";

/** Chromium cannot wait indefinitely for the background's decision about a request. */
const DECISION_TIMEOUT_MS = 5_000;

type Request = Parameters<BrowserPolicy>[0];

/** The window asks for a decision; it never interprets an answer from another browser generation. */
export type LiveRequestAuthority = {
  generation: string;
  decide(
    generation: string,
    request: Request,
    signal: AbortSignal,
    source?: WebContents,
  ): Promise<boolean>;
};

export function requestDecisions(authority: LiveRequestAuthority) {
  let held: LiveRequestAuthority | null = authority;
  const pending = new Set<(allowed: boolean) => void>();
  return {
    ask(
      request: Request,
      valid: () => boolean,
      answer: (allowed: boolean) => void,
      source?: WebContents,
    ): void {
      if (!held || !valid()) {
        answer(false);
        return;
      }
      const wait = new AbortController();
      const finish = (allowed: boolean): void => {
        if (!pending.delete(finish)) return;
        clearTimeout(timeout);
        const release = allowed && held !== null && valid();
        if (!release) wait.abort();
        answer(release);
      };
      const timeout = setTimeout(() => finish(false), DECISION_TIMEOUT_MS);
      pending.add(finish);
      void Promise.resolve()
        .then(() =>
          held && valid() ? held.decide(held.generation, request, wait.signal, source) : false,
        )
        .then(
          (allowed) => finish(allowed === true),
          () => finish(false),
        );
    },
    end(): void {
      if (!held) return;
      held = null;
      for (const refuse of pending) refuse(false);
    },
  };
}
