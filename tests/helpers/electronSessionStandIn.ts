import type { Session, WebContents } from "electron";

/** The steps that end a live page's session, by Electron's own names. */
export type SessionClearStep =
  | "closeAllConnections"
  | "clearStorageData"
  | "clearCache"
  | "clearAuthCache";

type RequestDetails = {
  url: string;
  resourceType: string;
  initiatorOrigin?: string;
  method?: string;
  webContents?: WebContents;
};

type WorkerStatusListener = (details: { versionId: number; runningStatus: string }) => void;

type BeforeRequest = (
  details: RequestDetails,
  callback: (response: { cancel?: boolean }) => void,
) => void;

/**
 * Electron's `Session`, as far as a live page's session reads it
 * (src/main/livePages/session.ts): each clearing step it takes is noted in
 * order, a step named in `fails` rejects as Electron's does, one named in
 * `holds` settles only once its promise does, and `refuses` puts a request
 * to its `onBeforeRequest` hook as Chromium would. The service worker
 * versions in `running` run until `stopWorker` stops one, which tells its
 * listeners as Electron's `running-status-changed` does.
 */
export function sessionStandIn(
  partition: string,
  options: {
    fails?: Partial<Record<SessionClearStep, Error>>;
    /** Runs as each clearing step starts, before it settles. */
    onStep?: (step: SessionClearStep) => void;
    holds?: Partial<Record<SessionClearStep, Promise<void>>>;
    running?: number[];
  } = {},
) {
  const steps: SessionClearStep[] = [];
  let beforeRequest: BeforeRequest | null = null;
  const running = new Set(options.running ?? []);
  const statusListeners = new Set<WorkerStatusListener>();
  const clear = (step: SessionClearStep) => async (): Promise<void> => {
    steps.push(step);
    options.onStep?.(step);
    await options.holds?.[step];
    const failure = options.fails?.[step];
    if (failure) throw failure;
  };
  const session = {
    setPermissionRequestHandler: () => undefined,
    setPermissionCheckHandler: () => undefined,
    setDevicePermissionHandler: () => undefined,
    setDisplayMediaRequestHandler: () => undefined,
    setSpellCheckerEnabled: () => undefined,
    on: () => session,
    webRequest: {
      onBeforeRequest: (_filter: unknown, listener: BeforeRequest) => {
        beforeRequest = listener;
      },
      onBeforeSendHeaders: () => undefined,
    },
    serviceWorkers: {
      getAllRunning: () =>
        Object.fromEntries(
          [...running].map((versionId) => [
            versionId,
            {
              scope: "https://example.com/",
              scriptUrl: "https://example.com/worker.js",
              renderProcessId: 1,
            },
          ]),
        ),
      on: (event: string, listener: WorkerStatusListener) => {
        if (event === "running-status-changed") statusListeners.add(listener);
      },
      off: (event: string, listener: WorkerStatusListener) => {
        if (event === "running-status-changed") statusListeners.delete(listener);
      },
    },
    closeAllConnections: clear("closeAllConnections"),
    clearStorageData: clear("clearStorageData"),
    clearCache: clear("clearCache"),
    clearAuthCache: clear("clearAuthCache"),
  };
  return {
    partition,
    session: session as unknown as Session,
    steps,
    /** Stops a running service worker, as Chromium does once nothing keeps it. */
    stopWorker(versionId: number): void {
      running.delete(versionId);
      for (const listener of [...statusListeners])
        listener({ versionId, runningStatus: "stopped" });
    },
    /** How many listen for a service worker's change of state. */
    statusListeners: () => statusListeners.size,
    /** The response Chromium waits for on a request owned by a live page. */
    request(details: RequestDetails): Promise<boolean> {
      return new Promise((resolve) => {
        if (!beforeRequest) throw new Error("no onBeforeRequest hook was set");
        beforeRequest(details, (response) => resolve(response.cancel === true));
      });
    },
    /** Whether the session's hook cancelled the request. */
    refuses(details: RequestDetails): boolean {
      if (!beforeRequest) throw new Error("no onBeforeRequest hook was set");
      let cancelled: boolean | undefined;
      beforeRequest(details, (response) => {
        cancelled = response.cancel === true;
      });
      if (cancelled === undefined) throw new Error("the hook never answered the request");
      return cancelled;
    },
  };
}
