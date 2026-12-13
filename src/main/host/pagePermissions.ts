import type { Session, WebContents } from "electron";
import type { AskGrants } from "./pageProtocol";

/** Whether grants let a site use a permission: a camera and microphone together need both. */
export function grantsAllow(
  grants: Pick<AskGrants, "has">,
  permission: string,
  origin: string,
  media: readonly string[],
): boolean {
  if (permission === "notifications" || permission === "clipboard-read") {
    return grants.has(permission, origin);
  }
  // A site's plain-text write, granted while the captain holds the browser (`AskGrants.allowWrites`).
  if (permission === "clipboard-sanitized-write") return grants.has("clipboard-write", origin);
  if (permission !== "media" || media.length === 0) return false;
  return media.every(
    (type) =>
      (type === "video" && grants.has("camera", origin)) ||
      (type === "audio" && grants.has("microphone", origin)),
  );
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/**
 * Every permission and device permission refused, as a task page's always
 * are, but what the captain let a site use for now (`pageGrants`).
 */
export function installPagePermissions(
  ses: Session,
  decide: (
    contents: WebContents | null,
    name: string,
    origin: string,
    media: readonly string[],
  ) => boolean,
): void {
  ses.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(
      decide(
        contents,
        permission,
        originOf(details.requestingUrl),
        "mediaTypes" in details ? (details.mediaTypes ?? []) : [],
      ),
    ),
  );
  // The check names the origin as a URL ("http://site/"), not an origin.
  ses.setPermissionCheckHandler((contents, permission, origin, details) =>
    decide(contents, permission, originOf(origin), details.mediaType ? [details.mediaType] : []),
  );
  ses.setDevicePermissionHandler(() => false);
}
