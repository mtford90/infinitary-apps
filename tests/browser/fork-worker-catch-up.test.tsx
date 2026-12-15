import type { DeviceView } from "@shared/devices";
import type { InvokeRequest } from "@shared/ipc";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { ADDRESSES, MINI, openDevices, selectDevice, shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// INFI-20: a Mac that missed the home Restart waits for its own exact click.
test("restarts only the paired Mac and exact fork update shown on its Devices row", async () => {
  const bridge = fakeBridge(freshHome());
  const { otherVersion: _, ...paired } = MINI;
  const forkCatchUp = {
    token: "f253cbc826ecb76fa14fe75cdbc9d321a44effa07cd398d0bde95af8fc7358d0",
    version: "0.8.19",
  };
  const worker: DeviceView = { ...paired, system: "macos", forkBuildMismatch: true, forkCatchUp };
  const updates: InvokeRequest<"inf:devices:update">[] = [];
  bridge.answer("inf:devices:list", [worker]);
  bridge.answer("inf:devices:addresses", ADDRESSES);
  bridge.answer("inf:devices:sign-ins", []);
  bridge.answer("inf:devices:nearby", () => ({ state: "off", user: null, macs: [] }));
  bridge.answer("inf:devices:update", (...request) => {
    updates.push(request);
    return worker;
  });
  await openSize();
  await openWindow(bridge);
  await openDevices();
  await userEvent.click(page.getByRole("button", { name: "List", exact: true }));
  await shown(`[data-device-select="${worker.id}"]`);
  await selectDevice(worker.id);
  const row = page.elementLocator(await shown(`[data-device-row="${worker.id}"]`));
  const restart = row.getByRole("button", { name: "Update to 0.8.19 and restart" });
  await expect.element(restart).toBeVisible();
  expect(updates).toEqual([]);
  await userEvent.click(restart);
  expect(updates).toEqual([[worker.id, { forkCatchUp: forkCatchUp.token }]]);
});
