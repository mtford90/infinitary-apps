import * as m from "@shared/i18n/messages.generated";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { afterEach, expect, it } from "vitest";
import { homeAt, stops } from "../../tests/helpers/computersHome";
import { CONTRACT_CHANGES } from "./connection/contractChanges";
import type { CoreServices } from "./coreServices";
import { createCoreDispatcher } from "./dispatcher";
import type { HostCapabilities } from "./host";

// INFI-20: a catch-up click is not permission to run the home's source.
afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop();
});

it("refuses a stale fork catch-up on a source home without granting Match or saving work", async () => {
  const commit = "5def3db5804c34e5a155f2b032475b2b732c58c2";
  const saves: string[] = [];
  const { connection, computers, deviceId, pairing } = homeAt(
    "192.168.65.2",
    { contract: PROTOCOL_VERSION, build: { commit, source: true } },
    {
      pauseTasks: async (id) => {
        saves.push(id);
        return "saved";
      },
    },
  );
  connection.tell({ deviceId, contact: "in-reach" });
  connection.tellVersion(deviceId, {
    app: "0.8.18",
    contract: PROTOCOL_VERSION,
    takesWork: true,
    changes: CONTRACT_CHANGES.names,
    build: { commit: "eee45086e79c04e3539841738fba8ba969dc4de6", source: true },
  });
  expect(computers.list().find((device) => device.id === deviceId)?.otherVersion?.source).toEqual({
    commit,
  });
  const dispatch = createCoreDispatcher({
    services: { computers, broadcastEvent: () => {} } as unknown as CoreServices,
    host: { app: { version: "0.8.19", platform: "darwin" } } as unknown as HostCapabilities,
    emit: () => {},
  });
  await expect(
    dispatch("inf:devices:update", [
      deviceId,
      { forkCatchUp: "f253cbc826ecb76fa14fe75cdbc9d321a44effa07cd398d0bde95af8fc7358d0" },
    ]),
  ).rejects.toThrow(m.refuseNoUpdateIsAvailable());
  expect(pairing.sourceAllowed(deviceId)).toBe(false);
  expect(saves).toEqual([]);
});
