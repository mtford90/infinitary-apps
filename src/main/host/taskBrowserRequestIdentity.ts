import type { Session } from "electron";

function isGoogleSignIn(address: string): boolean {
  const url = URL.parse(address);
  if (url?.protocol !== "https:") return false;
  return url.hostname === "accounts.google.com" || url.hostname === "accounts.youtube.com";
}

type Request = Pick<
  Electron.OnBeforeSendHeadersListenerDetails,
  "url" | "referrer" | "resourceType" | "requestHeaders"
>;

/** Google sign-in can reject the ordinary Chrome identity. An onward top-level navigation must not inherit the exception. */
export function googleSignInHeaders(
  { url, referrer, resourceType, requestHeaders }: Request,
  electronAgent: string,
): Record<string, string> | undefined {
  if (!isGoogleSignIn(url) && (resourceType === "mainFrame" || !isGoogleSignIn(referrer))) {
    return undefined;
  }
  const headers = { ...requestHeaders };
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === "user-agent") delete headers[name];
  }
  headers["User-Agent"] = electronAgent;
  return headers;
}

/** An identity without this app's name and version: an ordinary Chrome's. */
export function ordinaryUserAgent(userAgent: string): string {
  return userAgent
    .split(" ")
    .filter((part) => !/^(Electron|firstmate|infinitary)/i.test(part))
    .join(" ");
}

let originalAgent: string | undefined;

/** The ordinary fallback is installed early; later sessions still need the unmodified Electron identity. */
export function taskBrowserUserAgents(fallback: string): { electron: string; ordinary: string } {
  originalAgent ??= fallback;
  return { electron: originalAgent, ordinary: ordinaryUserAgent(originalAgent) };
}

export function installSignInIdentity(ses: Session, electronAgent: string): void {
  // A per-session hook sees the first request of popups and redirects without replaying navigation.
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const requestHeaders = googleSignInHeaders(details, electronAgent);
    callback(requestHeaders ? { requestHeaders } : {});
  });
}
