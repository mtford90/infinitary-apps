import { FORK_UPDATE_UNAVAILABLE, type HomeUpdate } from "@shared/homeUpdate";
import * as m from "@shared/i18n/messages.generated";
import type { UpdateInstallOptions } from "@shared/update";
import { askingView, askingViewLists } from "../askedFromAView";
import { contractChange } from "../connection/contractChanges";
import type { CoreDispatcherOptions } from "../dispatcher";
import { createHomeUpdates } from "./homeUpdate";

const FORK_WORKER_PUBLISHER = contractChange("fork-worker-publisher");

/**
 * This computer's own update as the core answers it (docs/view.md, "Updating
 * the first mate's computer"): `inf:update:status` for its own window, naming
 * the view that started an update under way, and the `inf:home-update:*`
 * requests any paired view asks. On a Mac whose first mate a command started,
 * only the window opened beside it replaces the copy, so every step is asked
 * of it, opening it first when it is closed.
 */
export function dispatcherHomeUpdates({ services, host, emit, ownWindow }: CoreDispatcherOptions) {
  const homeUpdates = createHomeUpdates({
    updates: services.updateChecker,
    ...(ownWindow && host.macUpdates
      ? {
          window: {
            open: () => ownWindow.open(),
            ask: async (
              step: "status" | "install" | "later",
              from?: string,
              options?: UpdateInstallOptions,
            ) =>
              (
                await ownWindow.ask({
                  kind: "update",
                  step,
                  ...(from ? { from } : {}),
                  ...(options?.now ? { now: true } : {}),
                })
              ).status,
            ...(host.openOwnWindow ? { start: host.openOwnWindow } : {}),
          },
        }
      : {}),
    stops: () => ({
      tasks: services.supervisor.updates.wouldStopHere(),
      jobs: services.jobs.runningCount(),
    }),
    asked: (from) => emit("inf:update:asked", { from }),
  });
  const askingViewName = (): string | undefined => {
    const id = askingView();
    return id ? services.devices.list().find((device) => device.id === id)?.name : undefined;
  };
  const forkView = (): boolean => {
    const id = askingView();
    return id !== undefined && services.computers.blocksReleaseFollowing(id);
  };
  return {
    "inf:update:status": () => homeUpdates.own(),
    "inf:home-update:status": async (): Promise<HomeUpdate> => {
      if (!forkView()) return homeUpdates.status();
      // Older desktop followers treat any version on this route as permission to follow it.
      if (!askingViewLists(FORK_WORKER_PUBLISHER)) throw new Error(m.viewHomeUpdateAtComputer());
      const { version, channel, stops } = await homeUpdates.status();
      return {
        version,
        channel,
        stops,
        step: FORK_UPDATE_UNAVAILABLE,
        offered: null,
        waitingFor: [],
        problem: null,
      };
    },
    "inf:home-update:install": async (options?: UpdateInstallOptions) => {
      if (forkView()) throw new Error(m.refuseNoUpdateIsAvailable());
      return homeUpdates.install(askingViewName(), options);
    },
    "inf:home-update:later": () => homeUpdates.later(),
  };
}
