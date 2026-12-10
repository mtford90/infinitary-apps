import * as m from "@shared/i18n/messages.generated";
import { secretName } from "@shared/secretNames";
import { escapeCardText } from "../orchestrator/cardText";
import { SCRATCH_PROJECT_ID } from "../storage/projectStore";
import type { SecretIdentities } from "./approvalCard";
import type { ProtectedSecrets } from "./protected";

export type StandingChoice = {
  value: string;
  request: string;
  ref: string;
  scope: "project" | "all-projects";
  secret: string;
  scopeName: string;
  taskName: string;
  row: number;
  recommended: boolean;
};

export async function standingChoices(
  owner: ProtectedSecrets,
  requests: readonly string[],
  identities: SecretIdentities,
  taskName: (request: string) => string,
): Promise<StandingChoice[]> {
  const result: StandingChoice[] = [];
  for (const request of requests) {
    const description = owner.describe(request);
    for (const record of description?.standing?.records ?? []) {
      const candidate = await owner.standingCandidate(request, record.ref);
      if (!candidate) continue;
      const secret = secretName(identities, record.ref);
      const make = (scope: StandingChoice["scope"], scopeName: string, recommended: boolean) => {
        result.push({
          value: JSON.stringify([request, record.ref, scope]),
          request,
          ref: record.ref,
          scope,
          secret,
          scopeName,
          taskName: taskName(request),
          row: requests.indexOf(request) + 1,
          recommended,
        });
      };
      if (candidate.project.id !== SCRATCH_PROJECT_ID)
        make(
          "project",
          m.secretsStandingProjectName({
            project: `${candidate.project.name} (${candidate.project.key ?? candidate.project.id})`,
          }),
          owner.standingSuggested(record.ref, record.revision),
        );
      make("all-projects", m.secretsStandingAll(), false);
    }
  }
  return result;
}

export function standingControls(choices: readonly StandingChoice[]): string {
  if (!choices.length) return "";
  const text = escapeCardText;
  const suggested = choices.some((choice) => choice.recommended);
  return `<style>
    .secret-request:has([data-standing-control]) > dl:first-of-type { row-gap:6px; }
    .secret-request:has([data-standing-control]) > details { margin-top:6px; }
    .secret-request:has([data-standing-control]) > dl.inf-asks-buttons { margin-top:8px; }
    [data-standing-control] dl.inf-asks-buttons { margin-top:8px; }
  </style><div class="secret-request" data-standing-control><dl class="inf-asks-buttons" aria-label="${text(m.secretsStandingTitle())}"><div data-secret-allow="lasting"><dt></dt><dd><details><summary>${text(m.secretsStandingTitle())}${suggested ? ` · ${text(m.secretsStandingRecommended())}` : ""}</summary><label for="standing-secret-choice">${text(m.secretsStandingSecret())} · ${text(m.secretsStandingRisk())}</label><select id="standing-secret-choice" name="standing-choice" data-inf-options-only><option value="">${text(m.secretsStandingChoose())}</option>${choices.map((choice) => `<option value="${text(choice.value)}">${text(`${choice.row}. ${choice.secret} — ${choice.scopeName} — ${choice.taskName}${choice.recommended ? ` · ${m.secretsStandingRecommended()}` : ""}`)}</option>`).join("")}</select></details></dd></div></dl></div>`;
}
