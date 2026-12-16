import { HERE } from "@shared/deviceNames";
import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import { browserImportChannels } from "../browser/browserImports";
import { browserPolicyResult } from "../browser/browserPolicy";
import { privateSiteChannels } from "../browser/privateSites";
import type { CoreServices } from "../coreServices";
import { browserViewHandlers } from "./browserViewHandlers";

type BrowserHandlers = {
  [C in Extract<CoreInvokeChannel, `inf:browser:${string}`>]: (
    ...args: InvokeRequest<C>
  ) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/** What a task browser command answers on a core that keeps none (an installed build). */
export const NO_TASK_BROWSERS = `${HERE.This} keeps no task browsers.`;

/** The core dispatcher validates requests and authority before these calls. */
export function browserHandlers(services: CoreServices): BrowserHandlers {
  const readBrowserData = () => services.browserData ?? services.browsers;
  return {
    // Asked with nobody to show pictures to, such as the first mate's own
    // tools: there is nothing to watch for (`answerViewer` answers a viewer).
    "inf:browser:watch": () => ({ watching: false }),
    "inf:browser:unwatch": () => ({ ok: true as const }),
    "inf:browser:size": () => ({ ok: true as const }),

    ...browserViewHandlers(services, NO_TASK_BROWSERS),

    // The signed-in sites each computer keeps (docs/task-browser.md, "Signed-in sites").
    "inf:browser:sign-ins": async () =>
      readBrowserData()?.signInsView() ?? { available: false, signIns: [] },

    "inf:browser:sign-ins:automatic": async (site, id, automatic, deviceId) =>
      services.browsers
        ? services.browsers.allowAutomaticSignIn(site, id, automatic, deviceId)
        : { ok: false, text: NO_TASK_BROWSERS },

    "inf:browser:sign-ins:remove": async (site, deviceId) =>
      readBrowserData()?.removeSavedSignIn(site, deviceId) ?? { ok: false, text: NO_TASK_BROWSERS },

    "inf:browser:sign-ins:remove-all": async (deviceId) =>
      readBrowserData()?.removeAllSavedSignIns(deviceId) ?? { ok: false, text: NO_TASK_BROWSERS },
    ...privateSiteChannels(() => readBrowserData()?.privateSites, NO_TASK_BROWSERS),
    ...browserImportChannels(() => readBrowserData()?.imports),
    "inf:browser:private-sites:add": (site) =>
      services.policy.current().effective.disableBrowser
        ? browserPolicyResult()
        : (services.browsers?.privateSites.add(site) ?? { ok: false, text: NO_TASK_BROWSERS }),
  };
}
