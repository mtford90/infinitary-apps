import { randomUUID } from "node:crypto";
import type { Session } from "electron";

/** Without the `persist:` prefix a partition's site data lives in memory only. */
export const LIVE_PAGE_PARTITION_PREFIX = "fm-live-page-";

/** Whether a page of the browser may load this request. */
export type LivePagePolicy = (request: { url: string; topLevel: boolean }) => boolean;

export type LivePageSession = {
  readonly partition: string;
  readonly session: Session;
  /** Drops the hooks and everything the browser's pages kept. */
  end(): Promise<void>;
};

/**
 * One browser's own session in the window program: in memory, its own
 * partition, no permission or device ever granted, no download kept, and
 * every request asked of the browser's policy first. Its pages share it and
 * nothing else does.
 */
export function openLivePageSession(
  fromPartition: (partition: string) => Session,
  allow: LivePagePolicy,
): LivePageSession {
  const partition = `${LIVE_PAGE_PARTITION_PREFIX}${randomUUID()}`;
  const ses = fromPartition(partition);
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  const refuseDownload = (event: Electron.Event): void => event.preventDefault();
  ses.on("will-download", refuseDownload);
  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) =>
    callback({
      cancel: !allow({ url: details.url, topLevel: details.resourceType === "mainFrame" }),
    }),
  );
  ses.setSpellCheckerEnabled(false);
  let ending: Promise<void> | null = null;
  return {
    partition,
    session: ses,
    end: () => {
      ending ??= (async () => {
        ses.off("will-download", refuseDownload);
        ses.webRequest.onBeforeRequest(null);
        await Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()]);
      })();
      return ending;
    },
  };
}
