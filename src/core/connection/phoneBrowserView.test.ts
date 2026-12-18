import { PHONE_BROWSER_VIEW_CHANGE, type TaskBrowserSize } from "@shared/taskBrowser";
import { expect, it, vi } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { BrowserViews } from "../browser/browserViews";
import type { BrowserFrameSink } from "../browser/taskBrowserOptions";
import type { CoreDispatch } from "../dispatcher";

// INFI-93's part 2 (docs/ios.md, "A task's page on the phone"): a paired phone watches a
// task's browser over its own connection as a view does. Its welcome names the change, the
// page's pictures reach that phone alone as live frames, its size reaches the browsers, and
// its watch ends when it unwatches or its connection drops.
it("sends a watching phone the task's pictures, and nothing once it stops", async () => {
  const sinks = new Map<BrowserFrameSink, string>();
  const sizes: (TaskBrowserSize | null)[] = [];
  const views = new BrowserViews(() => ({
    watch: (taskId, sink) => {
      sinks.set(sink, taskId);
      return () => sinks.delete(sink);
    },
    sizeView: (_taskId, _sink, size) => sizes.push(size),
  }));
  const actors: unknown[] = [];
  const at = await home({
    dispatch: (async (channel, args, actor, viewer) => {
      actors.push(actor);
      const [taskId, size] = args as [string, TaskBrowserSize | null];
      if (!viewer) throw new Error(`No viewer for ${channel}`);
      if (channel === "inf:browser:watch") return views.watch(viewer, taskId);
      if (channel === "inf:browser:unwatch") {
        views.unwatch(viewer, taskId);
        return { ok: true };
      }
      if (channel === "inf:browser:size") {
        views.size(viewer, taskId, size);
        return { ok: true };
      }
      throw new Error(`Unexpected request ${channel}`);
    }) as CoreDispatch,
  });
  const grant = await at.join("view");
  const phone = await connectClient(grant, { system: { system: "ios" } });
  const mac = await connectClient(grant, {});
  expect(phone.welcome.changes).toContain(PHONE_BROWSER_VIEW_CHANGE);

  expect(await phone.invoke("inf:browser:watch", ["task-1"])).toEqual({ watching: true });
  expect(actors).toEqual([expect.objectContaining({ kind: "captain" })]);
  await phone.invoke("inf:browser:size", ["task-1", { width: 390, height: 640 }]);
  expect(sizes).toEqual([{ width: 390, height: 640 }]);

  const frame = { data: "/9j/4AAQ", width: 390, height: 640 };
  for (const sink of sinks.keys()) sink(frame);
  await vi.waitFor(() => expect(phone.lives).toHaveLength(1));
  expect(phone.lives[0]).toEqual({
    channel: "inf:browser:frame",
    payload: { taskId: "task-1", ...frame },
  });
  // The Mac on the same pairing never asked, so it gets none of the phone's pictures.
  expect(mac.lives).toEqual([]);

  await phone.invoke("inf:browser:unwatch", ["task-1"]);
  expect(sinks.size).toBe(0);

  // A drop ends a watch the phone never ended itself.
  await phone.invoke("inf:browser:watch", ["task-2"]);
  expect([...sinks.values()]).toEqual(["task-2"]);
  await phone.close();
  await vi.waitFor(() => expect(sinks.size).toBe(0));
  await mac.close();
});
