import { randomUUID } from "node:crypto";
import type { Session } from "electron";
import { allows, type BrowserPolicy, policyRequestOf } from "../host/pagePolicy";

/** Without the `persist:` prefix a partition's site data lives in memory only. */
export const LIVE_PAGE_PARTITION_PREFIX = "fm-live-page-";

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
): LivePageSession {
  const partition = `${LIVE_PAGE_PARTITION_PREFIX}${randomUUID()}`;
  const ses = fromPartition(partition);
  let open = true;
  const allow: LivePagePolicy = (request) => open && allows(policy, request);
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  // The hooks stay for the program's life: Electron keeps a partition's
  // session until the program ends, so an ended one refuses everything.
  ses.on("will-download", (event) => event.preventDefault());
  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) =>
    callback({ cancel: !allow(policyRequestOf(details)) }),
  );
  ses.setSpellCheckerEnabled(false);
  let ending: Promise<string[]> | null = null;
  return {
    partition,
    session: ses,
    allow,
    end: () => {
      ending ??= (async () => {
        open = false;
        const problems: string[] = [];
        // In this order: nothing new starts, what is under way stops, then what was
        // kept goes, service workers' registrations among it, which stops them.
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
        return problems;
      })();
      return ending;
    },
  };
}
