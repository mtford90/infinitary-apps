import type { HostCapabilities } from "../host";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { ManagedPolicyOwner } from "../policy/managedPolicy";
import { channelPolicyOf } from "./channelLock";
import { createInstalledUpdateChecker, type InstalledUpdateCheckerOptions } from "./updateChecker";
import { crewWorkFor } from "./updateWork";

/**
 * The home's update checker, saving running crew work before an update
 * replaces the copy and following any channel locked by managed policy
 * (docs/alpha.md, docs/managed-policy.md).
 */
export function startHomeUpdateChecker({
  host,
  supervisor,
  policy,
  forkWorkersFor,
}: {
  host: Pick<
    HostCapabilities,
    "app" | "forkUpdates" | "macUpdates" | "openExternal" | "relaunch" | "endForInstaller"
  >;
  supervisor: Pick<CrewSupervisor, "updates">;
  policy: ManagedPolicyOwner;
  /** The computers a signed fork update restarts beside this Mac (`computers.forkRestartWorkers`). */
  forkWorkersFor?: InstalledUpdateCheckerOptions["forkWorkersFor"];
}) {
  return createInstalledUpdateChecker({
    app: host.app,
    ...(host.forkUpdates
      ? {
          forkDriver: host.forkUpdates,
          ...(forkWorkersFor ? { forkWorkersFor } : {}),
        }
      : {}),
    ...(host.macUpdates ? { macDriver: host.macUpdates } : {}),
    openExternal: (url) => host.openExternal(url),
    ...(host.relaunch ? { relaunch: host.relaunch } : {}),
    ...(host.endForInstaller ? { endForInstaller: host.endForInstaller } : {}),
    // This computer's crew saves its running work before an update
    // replaces the copy (docs/alpha.md, "Saving work before an update").
    work: crewWorkFor(supervisor.updates),
    // An update channel the organization locks is the one read (docs/managed-policy.md).
    policy: channelPolicyOf(policy),
  });
}
