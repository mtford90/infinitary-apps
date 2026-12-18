import { hostPlatform } from "../platform";
import { BRING_OUTPUT_MAX_BYTES } from "./bringOutput";
import type { BringRead } from "./bringRead";
import { type ReadValue, readValue, zeroFill } from "./bringReaders";
import { type BoundSource, bindSource, readSource } from "./bringSource";
import { recipientVariables } from "./recipient";

export function bindOnePassword(base: NodeJS.ProcessEnv) {
  const windows = hostPlatform() === "win32";
  return bindSource(
    { run: [windows ? "op.exe" : "op", "read", "--no-newline", "--"] },
    base,
    windows ? base.USERPROFILE : base.HOME,
  );
}

export async function readOnePassword(
  source: BoundSource,
  names: readonly string[],
  base: NodeJS.ProcessEnv,
  limitMs: number,
): Promise<BringRead> {
  if (source.kind !== "run") return { ended: "changed" };
  // The desktop app's local connection may need its session directory on Linux.
  // Never give op an inherited session or service-account token.
  const variables = [...recipientVariables(), "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];
  const deadline = performance.now() + limitMs;
  const values = new Map<string, ReadValue>();
  let size = 0;
  let complete = false;
  try {
    for (const name of names) {
      const left = deadline - performance.now();
      if (left <= 0) return { failed: { signal: "SIGKILL" } };
      const reply = await readSource(
        { ...source, argv: [...source.argv, name] },
        base,
        left,
        variables,
      ).catch(() => ({ failed: {} }) as const);
      if (typeof reply === "string") return { ended: reply };
      if ("failed" in reply) return reply;
      try {
        size += reply.output.length;
        if (size > BRING_OUTPUT_MAX_BYTES) return { ended: "too-large" };
        values.set(name, readValue(reply.output));
      } finally {
        reply.output.fill(0);
      }
    }
    complete = true;
    return { values };
  } finally {
    if (!complete) zeroFill(values.values());
  }
}
