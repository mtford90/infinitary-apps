import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { hostEnv, hostPath } from "../../src/core/hostEnv";
import { scratchDir } from "./scratchDirs";

export const DEPLOY_FIELD = {
  reference: "op://Staging/Deploy/API credential/password",
  name: "Deploy key",
  place: "Staging",
  value: "test_deploy_01\n",
};
export const DATABASE_FIELD = {
  reference: "op://Staging/Database/password",
  name: "Database password",
  value: "test_database_02",
};
export const WEBHOOK_FIELD = {
  reference: "op://Production/Webhook/token",
  name: "Webhook token",
  value: "test_webhook_03",
};
export const ONE_PASSWORD_FIELDS = [DEPLOY_FIELD, DATABASE_FIELD, WEBHOOK_FIELD].map(
  ({ value: _value, ...field }) => field,
);

function sh(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function onePasswordCli() {
  const folder = realpathSync(scratchDir("one-password-proof-"));
  const op = join(folder, "op");
  const transcript = join(folder, "read-fields");
  const rejectFile = join(folder, "reject-field");
  // Nothing in the executable reports a successful read unless the invocation uses
  // op's read syntax and passes exactly one reference as a single argument.
  writeFileSync(
    op,
    `#!/bin/sh
[ "$#" = 4 ] && [ "$1" = read ] && [ "$2" = --no-newline ] && [ "$3" = -- ] || exit 2
[ -z "\${OP_SESSION_STAGING-}\${OP_SERVICE_ACCOUNT_TOKEN-}" ] || exit 3
printf '%s\\n' "$4" >> ${sh(transcript)}
if [ -f ${sh(rejectFile)} ] && [ "$4" = "$(/bin/cat ${sh(rejectFile)})" ]; then
  printf '%s' ${sh(WEBHOOK_FIELD.value)} >&2
  exit 4
fi
case "$4" in
${[DEPLOY_FIELD, DATABASE_FIELD, WEBHOOK_FIELD].map((f) => `  ${sh(f.reference)}) printf '%s' ${sh(f.value)} ;;`).join("\n")}
  *) exit 5 ;;
esac
`,
    { mode: 0o755 },
  );
  return {
    op,
    folder,
    path: [folder, hostPath()].join(delimiter),
    environment: () => ({
      ...hostEnv(),
      PATH: [folder, hostPath()].join(delimiter),
      HOME: folder,
      OP_SESSION_STAGING: "test_session_not_for_op",
      OP_SERVICE_ACCOUNT_TOKEN: "test_service_token_not_for_op",
    }),
    reads: () =>
      existsSync(transcript) ? readFileSync(transcript, "utf8").trimEnd().split("\n") : [],
    reject: (reference: string) => writeFileSync(rejectFile, reference),
  };
}
