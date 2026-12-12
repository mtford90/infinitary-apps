import type { HostBrowserCookies, HostCookie } from "../host";

/**
 * One engine's kept profile signs out of sites, as `HostKeptProfiles.forget`
 * asks (docs/task-browser.md, "Signed-in sites"): the cookies `pick` chooses
 * go, each origin's own page storage goes whatever the cookies did, even
 * when the jar could not be read, and only then does the profile's jar read
 * again. A jar passes over a cookie its browser would not remove, so one
 * `pick` still finds there, or a jar that cannot be read, fails the
 * sign-out, and Remove says so, never that it signed out.
 */
export async function signOutOfKept(
  cookies: HostBrowserCookies,
  pick: (cookies: readonly HostCookie[]) => HostCookie[],
  clearOrigins: () => Promise<void>,
): Promise<void> {
  // A cookie a failed read or removal left, the read after the page storage finds.
  await cookies
    .all()
    .then((all) => cookies.remove(pick(all)))
    .catch(() => undefined);
  await clearOrigins();
  if (pick(await cookies.all()).length > 0) throw new Error("the kept profile kept a cookie");
}

/**
 * Each engine's kept profile signs out in turn, one that fails sparing none
 * after it: the first failure is thrown once every engine has run.
 */
export async function inEveryKept(steps: readonly (() => Promise<void>)[]): Promise<void> {
  let failure: { error: unknown } | undefined;
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}
