import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// INFI-14: Restart only authorizes the fork and paired Macs shown at confirmation.
test("the fork Restart shows its paired Macs and sends those names with the clicked offer", async () => {
  const bridge = fakeBridge(freshHome());
  const ready = {
    currentVersion: "0.8.18",
    latestVersion: "0.8.19",
    channel: "stable" as const,
    updateAvailable: true,
    releaseUrl: null,
    upgradeCommand: "",
    phase: "ready" as const,
    prepared: "f253cbc826ecb76fa14fe75cdbc9d321a44effa07cd398d0bde95af8fc7358d0",
    restartWorkers: ["Mac mini", "Mac Studio"],
    install: { asksPassword: false, restarts: true },
  };
  const installs: unknown[] = [];
  bridge.answer("inf:update:status", ready);
  bridge.answer("inf:update:check", ready);
  bridge.answer("inf:update:install", (options) => {
    installs.push(options);
    return { ok: true };
  });
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "General", exact: true }));
  const settings = page.getByRole("tabpanel");
  const scope =
    "This also lets the app restart on Mac mini and Mac Studio after saving work there.";
  await expect.element(settings.getByText(scope, { exact: false })).toBeVisible();
  expect(installs).toEqual([]);
  await userEvent.click(
    page.getByRole("button", { name: "Update available: 0.8.19", exact: true }),
  );
  const notice = page.elementLocator(
    document.querySelector('[data-update-channel="stable"]') as HTMLElement,
  );
  await expect.element(notice.getByText(scope, { exact: false })).toBeVisible();
  await userEvent.click(notice.getByRole("button", { name: "Restart", exact: true }));
  expect(installs).toEqual([
    { prepared: ready.prepared, restartWorkers: ["Mac mini", "Mac Studio"] },
  ]);
});
