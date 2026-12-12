import type { Session } from "electron";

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
};

type BeforeRequest = (
  details: RequestDetails,
  callback: (response: { cancel?: boolean }) => void,
) => void;

/**
 * Electron's `Session`, as far as a live page's session reads it
 * (src/main/livePages/session.ts): each clearing step it takes is noted in
 * order, a step named in `fails` rejects as Electron's does, and `request`
 * puts a request to its `onBeforeRequest` hook as Chromium would.
 */
export function sessionStandIn(
  partition: string,
  options: {
    fails?: Partial<Record<SessionClearStep, Error>>;
    /** Runs as each clearing step starts, before it settles. */
    onStep?: (step: SessionClearStep) => void;
  } = {},
) {
  const steps: SessionClearStep[] = [];
  let beforeRequest: BeforeRequest | null = null;
  const clear = (step: SessionClearStep) => async (): Promise<void> => {
    steps.push(step);
    options.onStep?.(step);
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
