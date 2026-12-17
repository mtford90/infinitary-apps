import { FORM_RESEND, type HostLoadOutcome } from "@core/host";
import type { WebContents } from "electron";
import { answersForm } from "./documentRequest";

/** How long a load the page started on its own is waited for. */
const SETTLE_MS = 10_000;

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && code) return code;
  return error instanceof Error ? error.message : String(error);
}

function nextLoad(contents: WebContents, bound: number): Promise<HostLoadOutcome> {
  return new Promise((resolve) => {
    let failed: string | undefined;
    const onFail = (
      _event: unknown,
      _code: number,
      description: string,
      _url: string,
      isMainFrame: boolean,
    ): void => {
      if (isMainFrame) failed = description;
    };
    const finish = (): void => {
      clearTimeout(timer);
      contents.off("did-fail-load", onFail);
      contents.off("did-stop-loading", finish);
      resolve(failed ? { ok: false, code: failed } : { ok: true });
    };
    const timer = setTimeout(finish, bound);
    contents.on("did-fail-load", onFail);
    contents.on("did-stop-loading", finish);
  });
}

/** Waits for Chromium's own result without replacing a navigation or replaying a form. */
export function pageNavigation(contents: WebContents) {
  let lastStatus: number | undefined;
  const navigated = (_event: Electron.Event, _url: string, status: number): void => {
    lastStatus = status > 0 ? status : undefined;
  };
  contents.on("did-navigate", navigated);
  return {
    load: async (url: string): Promise<HostLoadOutcome> => {
      lastStatus = undefined;
      try {
        await contents.loadURL(url);
        return lastStatus === undefined ? { ok: true } : { ok: true, status: lastStatus };
      } catch (error) {
        return { ok: false, code: codeOf(error) };
      }
    },
    history: async (direction: "back" | "forward"): Promise<HostLoadOutcome> => {
      const history = contents.navigationHistory;
      const can = direction === "back" ? history.canGoBack() : history.canGoForward();
      if (!can) return { ok: false, code: "no-history" };
      const done = nextLoad(contents, SETTLE_MS);
      if (direction === "back") history.goBack();
      else history.goForward();
      return done;
    },
    reload: async (): Promise<HostLoadOutcome> => {
      if (answersForm(contents)) return { ok: false, code: FORM_RESEND };
      const done = nextLoad(contents, SETTLE_MS);
      contents.reload();
      return done;
    },
    settle: async (): Promise<void> => {
      if (contents.isDestroyed() || !contents.isLoading()) return;
      await nextLoad(contents, SETTLE_MS);
    },
    end: (): void => {
      if (!contents.isDestroyed()) contents.off("did-navigate", navigated);
    },
  };
}
