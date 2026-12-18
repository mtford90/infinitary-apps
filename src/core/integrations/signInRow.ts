import type { IntegrationKind } from "@shared/integrations";
import type { SignInTarget } from "./binding";
import type { IntegrationRow } from "./connectionNames";

/**
 * The row a sign-in of `kind` signs in again: the one `target` names, the
 * kind's own (its identity's, when it declares one) without a target, or
 * none for another account's new row, which holds no name until it says
 * whose it is, so its kind's name only words the wait.
 */
export function signInRow(
  rows: IntegrationRow[],
  kind: IntegrationKind,
  identity: string | undefined,
  target: SignInTarget | undefined,
): IntegrationRow | undefined {
  if (target?.another) return undefined;
  const id = target?.id ?? identity;
  return rows.find(
    (row) => row.binding.kind === kind && (id === undefined || row.connection.id === id),
  );
}
