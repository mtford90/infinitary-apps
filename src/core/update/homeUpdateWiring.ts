import { homeFollowersOf } from "@shared/homeFollowers";
import { FORK_UPDATE_UNAVAILABLE, HOME_STOPS_MAX, type HomeUpdate } from "@shared/homeUpdate";
import * as m from "@shared/i18n/messages.generated";
import type { UpdateChannel } from "@shared/update";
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
            ask: async (step, from) =>
              (await ownWindow.ask({ kind: "update", step, ...(from ? { from } : {}) })).status,
            channel: async (next) =>
              (await ownWindow.ask({ kind: "update", step: "channel", channel: next })).status,
            checks: () => ownWindow.checksUpdates(),
            ...(host.openOwnWindow ? { start: host.openOwnWindow } : {}),
          },
        }
      : {}),
    stops: () => ({
      tasks: services.supervisor.updates.wouldStopHere(),
      jobs: services.jobs.runningCount(),
      jobsBy: [...services.jobs.runningByOwner()].slice(0, HOME_STOPS_MAX).map(([owner, jobs]) => ({
        task: services.tasks.get(owner)?.title ?? m.settingsHomeUpdateFirstMate(),
        jobs,
      })),
    }),
    asked: (from) => emit("inf:update:asked", { from }),
    followers: (asker) => homeFollowersOf(services.computers.list(), asker),
  });
  const askingViewName = (): string | undefined => {
    const id = askingView();
    return id ? services.devices.list().find((device) => device.id === id)?.name : undefined;
  };
  const forkView = (): boolean => {
    const id = askingView();
    return id !== undefined && services.computers.blocksReleaseFollowing(id);
  };
  // A fork view reads the home's version and stops, never an offer to follow.
  const forFork = async (read: () => Promise<HomeUpdate>): Promise<HomeUpdate> => {
    if (!forkView()) return read();
    // Older desktop followers treat any version on this route as permission to follow it.
    if (!askingViewLists(FORK_WORKER_PUBLISHER)) throw new Error(m.viewHomeUpdateAtComputer());
    const { version, channel, stops } = await read();
    return {
      version,
      channel,
      stops,
      step: FORK_UPDATE_UNAVAILABLE,
      offered: null,
      waitingFor: [],
      problem: null,
    };
  };
  return {
    "inf:update:status": () => homeUpdates.own(),
    "inf:home-update:status": () => forFork(() => homeUpdates.status(askingView())),
    "inf:home-update:check": () => forFork(() => homeUpdates.check(askingView())),
    "inf:home-update:channel": (next: UpdateChannel) =>
      forFork(() => homeUpdates.channel(next, askingView())),
    // An Update now from an older view, its argument, waits as Update does.
    "inf:home-update:install": async () => {
      if (forkView()) throw new Error(m.refuseNoUpdateIsAvailable());
      return homeUpdates.install(askingViewName());
    },
    "inf:home-update:later": () => homeUpdates.later(),
    "inf:update:password-free-off": () =>
      services.updateChecker.passwordFreeOff?.() ?? services.updateChecker.getStatus(),
  };
}
