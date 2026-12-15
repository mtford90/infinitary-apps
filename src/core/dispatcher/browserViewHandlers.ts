import * as m from "@shared/i18n/messages.generated";
import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import { askedFromAView } from "../askedFromAView";
import type { CoreServices } from "../coreServices";

type BrowserViewHandlers = {
  [C in Extract<
    CoreInvokeChannel,
    | "inf:browser:input"
    | "inf:browser:places"
    | "inf:browser:element"
    | "inf:browser:stop"
    | "inf:browser:reopen"
    | "inf:browser:take"
    | "inf:browser:ask"
    | "inf:browser:return"
    | "inf:browser:launch"
    | "inf:browser:launch-ask"
    | "inf:browser:launched"
    | "inf:browser:launched-sign-in"
    | "inf:browser:give"
    | "inf:browser:give-recipients"
  >]: (...args: InvokeRequest<C>) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/**
 * The captain's own hands on a task's browser view (docs/task-browser.md):
 * input, Point at's read, stop, open again, take and return control, a
 * page's question, and a browser of their own, which Open browser and the
 * first mate's asked launch open ("A browser you open").
 */
export function browserViewHandlers(
  services: CoreServices,
  /** What each answers on a core that keeps no task browsers (the dispatcher's `NO_TASK_BROWSERS`). */
  noBrowsers: string,
): BrowserViewHandlers {
  // A browser the captain opened is this computer's window's alone
  // (docs/task-browser.md, "A browser you open"): a paired view reaches
  // nothing of it, from before it starts to after it ends.
  const viewRefused = (taskId: string): { ok: false; text: string } | undefined =>
    askedFromAView() && services.browsers?.isLaunched(taskId)
      ? { ok: false, text: m.cardBrowserLaunchOnlyHere() }
      : undefined;
  const returning = new Set<string>();
  return {
    // The captain's own input while they have control (docs/task-browser.md,
    // "Taking control"): refused unless he holds the browser; nothing here
    // or in the browser records it.
    "inf:browser:input": async (taskId, input) =>
      viewRefused(taskId) ??
      (services.browsers
        ? services.browsers.captainInput(taskId, input)
        : { ok: false, text: noBrowsers }),

    // What the task's page names on screen, read once when the captain's Point at
    // holds its picture (docs/task-browser.md, "Pointing at a page"); nothing is recorded.
    "inf:browser:places": async (taskId) =>
      services.browsers ? services.browsers.places(taskId) : { ok: false as const },
    "inf:browser:element": async (taskId, ask) =>
      services.browsers ? services.browsers.element(taskId, ask) : { ok: false as const },

    // The captain's own clicks in a task's browser view (docs/task-browser.md).
    "inf:browser:stop": (taskId) =>
      viewRefused(taskId) ??
      services.browsers?.stopByCaptain(taskId) ?? { ok: false, text: noBrowsers },

    "inf:browser:reopen": async (taskId) =>
      viewRefused(taskId) ??
      (services.browsers ? services.browsers.reopen(taskId) : { ok: false, text: noBrowsers }),

    "inf:browser:take": async (taskId, handle) =>
      viewRefused(taskId) ??
      (services.browsers
        ? services.browsers.takeControl(taskId, handle)
        : { ok: false, text: noBrowsers }),

    "inf:browser:ask": async (taskId, handle, id, answer) =>
      viewRefused(taskId) ??
      (services.browsers
        ? services.browsers.answerAsk(taskId, handle, id, answer)
        : { ok: false, text: noBrowsers }),

    // Words left in the docked request's field wait for the return's one
    // wake (docs/task-browser.md, "Asking for help"), which may come from
    // another computer after this answers; a refused return lets them go.
    "inf:browser:return": async (taskId, handle, options) => {
      const refused = viewRefused(taskId);
      if (refused) return refused;
      if (!services.browsers) return { ok: false, text: noBrowsers };
      if (returning.has(taskId))
        return { ok: false, text: m.cardBrowserHandFailed({ place: "Infinitary" }) };
      const { words, ...rest } = options ?? {};
      const cardActions = services.supervisor.cardActions;
      returning.add(taskId);
      let returned = false;
      try {
        cardActions.holdReturnWords(taskId, words ?? null);
        const result = await services.browsers.returnControl(taskId, handle, rest);
        returned = result.ok;
        return result;
      } finally {
        if (!returned) cardActions.holdReturnWords(taskId, null);
        returning.delete(taskId);
      }
    },

    // The captain's Open browser, and this computer's window's answer to the
    // first mate's asked launch (docs/task-browser.md, "A browser you open").
    "inf:browser:launch": (request) => services.browserLaunches.launch(request),
    "inf:browser:launch-ask": ({ address }) => services.browserLaunches.ask(address),
    // Read by this computer's window alone: every other reader of the task gets nothing of it.
    "inf:browser:launched": (taskId) => services.browsers?.launchedFact(taskId) ?? null,
    "inf:browser:launched-sign-in": async (taskId, handle, choice) =>
      services.browsers
        ? services.browsers.launchedSignIn(taskId, handle, choice)
        : { ok: false, text: noBrowsers },
    // The captain's Give to crewmate (docs/task-browser.md, "Giving a page to
    // a crewmate"): only this computer's window gives what it alone shows.
    "inf:browser:give": (taskId, request) =>
      askedFromAView()
        ? { ok: false, text: m.cardBrowserLaunchOnlyHere() }
        : services.browserGifts.give(taskId, request),
    "inf:browser:give-recipients": (taskId) =>
      askedFromAView() ? [] : services.browserGifts.recipients(taskId),
  };
}
