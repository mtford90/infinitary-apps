import { type DeviceView, deviceViewSchema } from "@shared/devices";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// INFI-20: a strict older Devices window must still read a mismatched fork worker.
it("projects the exact catch-up offer only to views that can read it, including replay", async () => {
  const mini: DeviceView = {
    id: "mini",
    kind: "work",
    name: "Mac mini",
    system: "macos",
    pairedAt: 1_000,
    inReach: true,
    forkBuildMismatch: true,
    forkCatchUp: {
      version: "0.8.19",
      token: "f253cbc826ecb76fa14fe75cdbc9d321a44effa07cd398d0bde95af8fc7358d0",
    },
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:devices:list") return [mini];
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const known = ["fork-worker-publisher"];
  const older = await connectClient(grant, { changes: known });
  const current = await connectClient(grant, { changes: [...known, "fork-worker-catch-up"] });
  const oldList = z.array(deviceViewSchema.omit({ forkCatchUp: true }));
  const { forkCatchUp: _, ...before } = mini;
  const devicesPush = (push: { channel: string }) => push.channel === "inf:devices";
  expect(oldList.parse(await older.invoke("inf:devices:list", []))).toEqual([before]);
  expect(await current.invoke("inf:devices:list", [])).toEqual([mini]);
  at.events.emit("inf:devices", [mini]);
  expect(oldList.parse((await older.push(devicesPush)).payload)).toEqual([before]);
  expect((await current.push(devicesPush)).payload).toEqual([mini]);
  const cursor = older.cursor();
  await older.close();
  at.events.emit("inf:devices", [mini]);
  const back = await connectClient(grant, { changes: known, cursor });
  expect(back.welcome.catchUp).toBe("replay");
  expect(oldList.parse((await back.push(devicesPush)).payload)).toEqual([before]);
  await back.close();
  await current.close();
});
