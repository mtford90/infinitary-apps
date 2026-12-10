import { randomUUID } from "node:crypto";
import { SCRATCH_PROJECT_ID } from "../storage/projectStore";
import { canonical } from "./custody";
import type { ProtectedSecrets } from "./protected";
import { SECRET_REQUEST_LIFETIME_MS, type SecretRequests } from "./requests";

export type StandingApprovalResult = "saved" | "changed" | "unconfirmed" | "unavailable";

/** Save only the one credential and scope the trusted request showed; never launch a use. */
export async function saveStandingApproval(options: {
  owner: { protected: ProtectedSecrets; requests: SecretRequests };
  request: string;
  ref: string;
  scope: "project" | "all-projects";
  now: () => number;
  reason: string;
}): Promise<StandingApprovalResult> {
  const { owner, request, ref, scope } = options;
  const pending = owner.requests.pending(request);
  if (!pending || !(await owner.requests.recheck(request))) return "changed";
  const candidate = await owner.protected.standingCandidate(request, ref);
  const authority = owner.protected.authority();
  if (
    !candidate ||
    !authority ||
    (scope === "project" && candidate.project.id === SCRATCH_PROJECT_ID)
  )
    return "changed";
  const rule = {
    id: randomUUID(),
    effect: "allow" as const,
    secret: ref,
    scope:
      scope === "project"
        ? {
            kind: "project" as const,
            project: candidate.project.id,
            revision: candidate.record.revision,
          }
        : { kind: "all-projects" as const, revision: candidate.record.revision },
    ...(scope === "project"
      ? { note: `${candidate.project.name} (${candidate.project.key ?? candidate.project.id})` }
      : {}),
  };
  if (
    authority.rules.some(
      (existing) =>
        existing.secret === ref && canonical(existing.scope ?? null) === canonical(rule.scope),
    )
  )
    return "changed";
  const proposal = owner.protected.proposeAuthority(
    {
      rules: [...authority.rules, rule],
      devices: authority.devices,
    },
    authority,
  );
  if (!proposal) return "unavailable";
  const proof = await owner.protected.confirmAuthority(
    proposal.digest,
    options.now() + SECRET_REQUEST_LIFETIME_MS,
    options.reason,
  );
  if (!proof) return "unconfirmed";
  const again = owner.requests.pending(request);
  if (!again || again.digest !== pending.digest || !(await owner.requests.recheck(request)))
    return "changed";
  const current = await owner.protected.standingCandidate(request, ref);
  if (!current || canonical(current) !== canonical(candidate)) return "changed";
  const saved = await owner.protected.saveAuthority(proposal.authority, proof, async () => {
    const latest = owner.requests.pending(request);
    if (!latest || latest.digest !== pending.digest || !(await owner.requests.recheck(request)))
      return false;
    const bound = await owner.protected.standingCandidate(request, ref);
    return (
      !!bound &&
      canonical(bound) === canonical(candidate) &&
      owner.requests.pending(request)?.digest === pending.digest
    );
  });
  if (saved !== "stored") return "unavailable";
  await owner.requests.invalidate(request);
  return "saved";
}
