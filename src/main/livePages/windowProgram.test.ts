import { afterEach, expect, it, vi } from "vitest";
import { endsForGood } from "../programEnd";
import { startLivePages } from "./windowProgram";

// Intent: INFI-68's plan leaves the program's shutdown as it was. On Linux a shutdown listener
// alone makes Electron take a lock that delays the system's shutdown, so the window program hears
// the computer shutting down only where a live page can open, on a Mac or in a source build's
// journey, and a Linux window beside a command keeps the shutdown it had.

const electron = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");
  return {
    app: Object.assign(new EventEmitter(), { quit: () => undefined }),
    power: new EventEmitter(),
  };
});

vi.mock("electron", () => ({
  app: electron.app,
  powerMonitor: electron.power,
  session: { fromPartition: () => undefined },
  BrowserWindow: class {},
  WebContentsView: class {},
}));
vi.mock("../host/electronHost", () => ({ holdDockHidden: () => undefined }));
vi.mock("../windows", () => ({
  appWindows: () => [],
  openMainWindows: () => [],
  personWindows: () => [],
}));

const platform = process.platform;
afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  electron.power.removeAllListeners();
  electron.app.removeAllListeners();
  Reflect.deleteProperty(globalThis, Symbol.for("infinitary.livePages"));
});

/** How many shutdown listeners the window program leaves on `on`, its trial switch as given. */
function shutdownListeners(on: NodeJS.Platform, trial: boolean): number {
  Object.defineProperty(process, "platform", { value: on });
  startLivePages({ unseenRun: true, reopen: () => undefined, trial });
  return electron.power.listenerCount("shutdown");
}

it("leaves a Linux window's shutdown as it was when no live page can open there", () => {
  expect(shutdownListeners("linux", false)).toBe(0);
});

it("hears the computer shutting down in a source build's journey on Linux", () => {
  expect(shutdownListeners("linux", true)).toBe(1);
});

it("hears the computer shutting down on a Mac, and marks the quit that follows as for good", () => {
  expect(shutdownListeners("darwin", false)).toBe(1);

  electron.power.emit("shutdown");

  expect(endsForGood()).toBe(true);
});
