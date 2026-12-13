import { randomUUID } from "node:crypto";
import type { Session, WebContents } from "electron";
import { noteDocumentRequest } from "../host/documentRequest";
import { allows, type BrowserPolicy, policyRequestOf } from "../host/pagePolicy";
import { installSignInIdentity } from "../host/taskBrowserRequestIdentity";
import { type LiveRequestAuthority, requestDecisions } from "./requestDecisions";

/** Without the `persist:` prefix a partition's site data lives in memory only. */
export const LIVE_PAGE_PARTITION_PREFIX = "fm-live-page-";

/**
 * How long an ended session waits for its service workers to stop. Chromium
 * stops a running worker a moment after clearing its registration, usually
 * within a second, but keeps it running for as long as a debugger is
 * attached to it.
 */
export const WORKERS_STOP_WITHIN_MS = 5_000;

/** Whether a page of the browser may load this request: the browser's policy. */
export type LivePagePolicy = BrowserPolicy;

export type LivePageSession = {
  readonly partition: string;
  readonly session: Session;
  /** The browser's policy, refusing everything once the session ends or when the policy throws. */
  readonly allow: LivePagePolicy;
  /** Refuses everything from now on, then drops what the browser's pages kept; answers what it could not clear. */
  end(): Promise<string[]>;
};

/**
 * One browser's own session in the window program: in memory, its own
 * partition, no permission or device ever granted, no download kept, and
 * every request asked of the browser's policy first. Its pages share it and
 * nothing else does.
 */
export function openLivePageSession(
  fromPartition: (partition: string) => Session,
  policy: LivePagePolicy,
  background?: { authority: LiveRequestAuthority; electronAgent: string },
): LivePageSession {
  const partition = `${LIVE_PAGE_PARTITION_PREFIX}${randomUUID()}`;
  const ses = fromPartition(partition);
  // The browser's policy until the session ends; Electron keeps the session,
  // and these hooks with it, for the program's life, so the ended session
  // refuses everything without keeping the policy or what it reaches.
  let held: LivePagePolicy | null = policy;
  const allow: LivePagePolicy = (request) => held !== null && allows(held, request);
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  // The hooks stay for the program's life: Electron keeps a partition's
  // session until the program ends, so an ended one refuses everything.
  ses.on("will-download", (event) => event.preventDefault());
  const decisions = background ? requestDecisions(background.authority) : null;
  const latestDocument = new WeakMap<WebContents, object>();
  if (background) installSignInIdentity(ses, background.electronAgent);
  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    const request = policyRequestOf(details);
    if (!decisions) {
      callback({ cancel: !allow(request) });
      return;
    }
    const { webContents, method } = details;
    // Chromium can replace a navigation while the policy reply is in flight. Only the
    // latest request for a page can update its form state.
    const document = request.topLevel && webContents ? {} : null;
    if (document && webContents) latestDocument.set(webContents, document);
    decisions.ask(
      request,
      () =>
        !webContents ||
        (!webContents.isDestroyed() && (!document || latestDocument.get(webContents) === document)),
      (allowed) => {
        // A popup's first POST can commit before the background learns it opened.
        // Record the method in the window program before Chromium can release it.
        if (allowed && request.topLevel && webContents) noteDocumentRequest(webContents, method);
        callback({ cancel: !allowed });
      },
    );
  });
  ses.setSpellCheckerEnabled(false);
  let ending: Promise<string[]> | null = null;
  return {
    partition,
    session: ses,
    allow,
    end: () => {
      ending ??= (async () => {
        held = null;
        decisions?.end();
        if (background) ses.webRequest.onBeforeSendHeaders(null);
        const problems: string[] = [];
        // In this order: nothing new starts, what is under way stops, then what was
        // kept goes, service workers' registrations among it.
        // i18n-exempt: each step's name in a diagnostics line, read by no person in the app
        for (const [what, step] of [
          ["connections", () => ses.closeAllConnections()],
          ["site data", () => ses.clearStorageData()],
          ["cache", () => ses.clearCache()],
          ["sign-ins", () => ses.clearAuthCache()],
        ] as const) {
          try {
            await step();
          } catch (error) {
            problems.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        // Clearing a registration answers before Chromium stops its running worker.
        const running = await workersRunningAfter(ses, WORKERS_STOP_WITHIN_MS);
        // i18n-exempt: a diagnostics line, read by no person in the app
        if (running > 0) problems.push(`service workers: ${running} still running`);
        return problems;
      })();
      return ending;
    },
  };
}

/** How many of the session's service workers still run once each stopped, or `withinMs` passed. */
function workersRunningAfter(ses: Session, withinMs: number): Promise<number> {
  // By version, as Chromium names each worker both in the list and in a change of its state.
  const running = new Set(Object.keys(ses.serviceWorkers.getAllRunning()).map(Number));
  if (running.size === 0) return Promise.resolve(0);
  return new Promise((resolve) => {
    const settle = () => {
      clearTimeout(cut);
      ses.serviceWorkers.off("running-status-changed", changed);
      resolve(running.size);
    };
    const changed = (details: { versionId: number; runningStatus: string }) => {
      if (details.runningStatus === "stopped") running.delete(details.versionId);
      if (running.size === 0) settle();
    };
    const cut = setTimeout(settle, withinMs);
    ses.serviceWorkers.on("running-status-changed", changed);
  });
}
