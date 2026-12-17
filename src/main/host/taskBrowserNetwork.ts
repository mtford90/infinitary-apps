import { GUARD_SIGN_IN_HOST } from "@core/browser/connectionGuard";
import type { HostBrowserProxy, HostBrowserRefusal } from "@core/host";
import { app, net, type Session, type WebContents } from "electron";

/** Each open browser's guard sign-in, by the guard's port: its session's proxy challenge. */
const guardSignIns = new Map<number, { username: string; password: string }>();
/** Where each task page's refusals go, for the app-wide sign-in event. */
const pageRefusals = new WeakMap<WebContents, (refusal: HostBrowserRefusal) => void>();
let signInsAnswered = false;

/**
 * Answer a task browser's session when its guard asks it to sign in, and
 * refuse a site's own sign-in box on a task page. Any other sign-in is not
 * a task browser's and is left as it was.
 */
function answerSignIns(): void {
  if (signInsAnswered) return;
  signInsAnswered = true;
  app.on("login", (event, contents, details, authInfo, callback) => {
    if (authInfo.isProxy) {
      const signIn = authInfo.host === "127.0.0.1" ? guardSignIns.get(authInfo.port) : undefined;
      if (!signIn) return;
      event.preventDefault();
      callback(signIn.username, signIn.password);
      return;
    }
    const refuse = contents ? pageRefusals.get(contents) : undefined;
    if (!refuse) return;
    event.preventDefault();
    callback();
    refuse({ kind: "sign-in-box", url: details.url });
  });
}

/** How long the session's sign-in to its guard may take before the page loads anyway. */
const SIGN_IN_MS = 5_000;

/**
 * Sign a browser's session in to its guard before its page loads. The
 * browser never answers a sign-in challenge for a page's cross-origin
 * picture, which may be its first connection off this Mac; signed in once,
 * the session sends the guard's sign-in with every connection after.
 */
function signInToGuard(ses: Session, proxy: HostBrowserProxy): Promise<void> {
  return new Promise((resolve) => {
    const request = net.request({ url: `https://${GUARD_SIGN_IN_HOST}/`, session: ses });
    const timer = setTimeout(() => request.abort(), SIGN_IN_MS);
    const done = (): void => {
      clearTimeout(timer);
      resolve();
    };
    request.on("login", (_authInfo, callback) => callback(proxy.username, proxy.password));
    // The guard answers with no tunnel, so this ends in an error, as it should.
    request.on("response", (response) => {
      response.on("data", () => undefined);
      response.on("end", done);
      response.on("error", done);
    });
    request.on("error", done);
    request.on("abort", done);
    request.end();
  });
}

/** The guard is installed before Chromium starts its first page, and leaves with the session. */
export async function installTaskBrowserGuard(
  ses: Session,
  proxy: HostBrowserProxy,
): Promise<() => void> {
  answerSignIns();
  const signIn = { username: proxy.username, password: proxy.password };
  guardSignIns.set(proxy.port, signIn);
  const forget = (): void => {
    if (guardSignIns.get(proxy.port) === signIn) guardSignIns.delete(proxy.port);
  };
  try {
    await ses.setProxy({ mode: "fixed_servers", proxyRules: `${proxy.host}:${proxy.port}` });
    await signInToGuard(ses, proxy);
    return forget;
  } catch (error) {
    forget();
    throw error;
  }
}

/** Site authentication never falls through to a native app prompt for a task page. */
export function refuseTaskPageAuthentication(
  contents: WebContents,
  refuse: (why: HostBrowserRefusal) => void,
): () => void {
  pageRefusals.set(contents, refuse);
  const certificate = (
    event: Electron.Event,
    url: string,
    error: string,
    _certificate: Electron.Certificate,
    callback: (trusted: boolean) => void,
  ): void => {
    event.preventDefault();
    callback(false);
    refuse({ kind: "certificate", url, code: error });
  };
  const clientCertificate = (
    event: Electron.Event,
    url: string,
    _list: Electron.Certificate[],
    callback: (certificate: Electron.Certificate) => void,
  ): void => {
    event.preventDefault();
    // No certificate: Electron's typing asks for one, its behavior takes none.
    (callback as (certificate?: Electron.Certificate) => void)();
    refuse({ kind: "client-certificate", url: url.toString() });
  };
  contents.on("certificate-error", certificate);
  contents.on("select-client-certificate", clientCertificate);
  return () => {
    pageRefusals.delete(contents);
    if (contents.isDestroyed()) return;
    contents.off("certificate-error", certificate);
    contents.off("select-client-certificate", clientCertificate);
  };
}
