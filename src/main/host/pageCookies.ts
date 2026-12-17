import type { HostBrowserCookies } from "@core/host";
import type { Session } from "electron";
import { cookieUrl } from "./pageProtocol";

/**
 * A task browser's cookies (docs/task-browser.md, "Signed-in sites"): its
 * in-memory session's own, read whole, written and removed as the core
 * asks. A cookie for one name is written without a domain, so it stays that
 * name's alone. A cookie the browser will not take is skipped; a write that
 * takes none fails.
 */
export function cookieJar(ses: Session, current = () => true): HostBrowserCookies {
  return {
    all: async () =>
      (await ses.cookies.get({})).map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain ?? "",
        hostOnly: cookie.hostOnly ?? false,
        path: cookie.path ?? "/",
        secure: cookie.secure ?? false,
        httpOnly: cookie.httpOnly ?? false,
        ...(cookie.session || cookie.expirationDate === undefined
          ? {}
          : { expirationDate: cookie.expirationDate }),
        sameSite: cookie.sameSite,
      })),
    set: async (cookies) => {
      let taken = 0;
      for (const cookie of cookies) {
        if (!current()) return;
        try {
          await ses.cookies.set({
            url: cookieUrl(cookie),
            name: cookie.name,
            value: cookie.value,
            ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
            path: cookie.path,
            secure: cookie.secure,
            httpOnly: cookie.httpOnly,
            ...(cookie.expirationDate === undefined
              ? {}
              : { expirationDate: cookie.expirationDate }),
            sameSite: cookie.sameSite,
          });
          taken += 1;
        } catch {
          // The browser refused this one; the site may still take the rest.
        }
      }
      if (cookies.length > 0 && taken === 0) throw new Error("the browser took none of them");
    },
    remove: async (cookies) => {
      for (const cookie of cookies) {
        if (!current()) return;
        await ses.cookies.remove(cookieUrl(cookie), cookie.name).catch(() => undefined);
      }
    },
  };
}
