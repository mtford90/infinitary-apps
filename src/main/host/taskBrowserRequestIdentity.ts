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
