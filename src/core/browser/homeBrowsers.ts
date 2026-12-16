import type { FmEvent } from "@shared/events";
import { strictestPolicy } from "@shared/managedPolicy";
import type { HomeDevices } from "../devices/homeDevices";
import type { CoreEventSink } from "../events";
import type { HostCapabilities } from "../host";
import type { AppPaths } from "../paths";
import type { PlacedSessions } from "../placed/placedSessions";
import type { SaidPolicies } from "../policy/computerPolicies";
import type { ManagedPolicyOwner } from "../policy/managedPolicy";
import type { LateTaskFacts } from "../tasks/homeTaskProtocol";
import type { TaskService } from "../tasks/taskService";
import { createHomeBrowserStores, startTaskBrowsers } from "./homeTaskBrowsers";

/**
 * The home's task browsers (docs/task-browser.md) and the administrator's
 * switch that turns them off, here and on each computer that runs work
 * (docs/managed-policy.md).
 */
export function startHomeBrowsers({
  host,
  paths,
  tasks,
  workDevices,
  devices,
  taskFacts,
  broadcastEvent,
  policy,
  saidPolicies,
  placed,
  emit,
  launchedEnded,
}: {
  host: Pick<
    HostCapabilities,
    "app" | "browser" | "importReaderProcess" | "browserImportKey" | "browserImportWindowOnly"
  >;
  paths: AppPaths;
  tasks: Pick<TaskService, "get" | "note" | "listActive" | "onChange">;
  workDevices: HomeDevices["work"];
  devices: HomeDevices["pairing"];
  taskFacts: LateTaskFacts;
  broadcastEvent: (event: FmEvent) => void;
  policy: Pick<ManagedPolicyOwner, "current" | "subscribe">;
  saidPolicies: SaidPolicies;
  placed: Pick<PlacedSessions, "browserCapability" | "legacyBrowserGrant">;
  emit: CoreEventSink;
  /** A browser the captain opened ended: its task closes (docs/task-browser.md, "A browser you open"). */
  launchedEnded?: (taskId: string) => void;
}) {
  const homeBrowserDisabled = () => policy.current().effective.disableBrowser;
  const browserDisabled = (taskId: string) => {
    const device = tasks.get(taskId)?.deviceId;
    return strictestPolicy([
      policy.current().effective,
      saidPolicies.of(device ?? "")?.effective ?? null,
    ]).disableBrowser;
  };
  const browserOptions = {
    host,
    paths,
    tasks,
    workDevices,
    devices,
    cardStack: () => taskFacts.cardStack,
    broadcastEvent,
    disabled: homeBrowserDisabled,
    taskDisabled: browserDisabled,
    browserCapability: (device: string) => placed.browserCapability(device),
    computerDisabled: (device: string) => saidPolicies.of(device)?.effective.disableBrowser,
    browserPolicyReported: (device: string) => saidPolicies.reportedInContact(device),
    legacyGrant: (task: string) => placed.legacyBrowserGrant(task),
    ...(launchedEnded ? { launchedEnded } : {}),
  };
  const browserData = createHomeBrowserStores(browserOptions);
  const readBrowsers = () =>
    browserData && startTaskBrowsers({ ...browserOptions, stores: browserData });
  let disabled = homeBrowserDisabled();
  const refreshBrowserPolicy = (deviceId?: string) => {
    browserData?.policyChanged(deviceId);
    emit("inf:policy:worker", null);
    taskFacts.cardStack?.cards.scheduleBroadcast();
  };
  policy.subscribe(() => {
    const next = homeBrowserDisabled();
    if (disabled === next) return;
    disabled = next;
    refreshBrowserPolicy();
  });
  saidPolicies.subscribe(refreshBrowserPolicy);
  workDevices.onWorkDevice(({ deviceId, contact }) => {
    if (contact === "gone") saidPolicies.disconnected(deviceId);
  });
  return { browserData, readBrowsers, browserDisabled };
}
