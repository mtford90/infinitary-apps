import { isUtf8 } from "node:buffer";
import { spawn } from "node:child_process";

/** Default byte cap for an approved JSON result returned from a protected command. */
export const DEFAULT_RESULT_MAX_BYTES = 65_536;

/** Hard ceiling for an approved JSON result returned from a protected command (256 KiB). */
export const MAX_RESULT_MAX_BYTES = 262_144;

/** Maximum nesting depth of a returned JSON result. */
export const MAX_RESULT_JSON_DEPTH = 32;

/** Maximum serialized byte size inlined into a secrets-use-ended wake; larger results are read via status. */
export const WAKE_RESULT_INLINE_MAX_BYTES = 4_096;

/** Minimum secret length for defense-in-depth containment checks on returned output. */
const MIN_SECRET_CHECK_BYTES = 8;

export type ResultFormat = "json";

/** Approved result channel bound into recipient facts, saved decisions and approval cards. */
export type ResultSpec = {
  format: ResultFormat;
  maxBytes: number;
};

/** Why an approved result channel withheld output after a zero-exit run. */
export type ResultError = "too-large" | "invalid-json" | "secret-detected";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export function validResultSpec(spec: unknown): spec is ResultSpec {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return false;
  const candidate = spec as Record<string, unknown>;
  if (!Object.keys(candidate).every((key) => key === "format" || key === "maxBytes")) return false;
  return (
    candidate.format === "json" &&
    typeof candidate.maxBytes === "number" &&
    Number.isInteger(candidate.maxBytes) &&
    candidate.maxBytes >= 1 &&
    candidate.maxBytes <= MAX_RESULT_MAX_BYTES
  );
}

export function formatResultSize(bytes: number): string {
  if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024} KB`;
  // i18n-exempt: byte count interpolated into localized approval-card copy
  return `${bytes} B`;
}

/**
 * Validate and parse bounded stdout bytes from a zero-exit protected run.
 * Secret containment is defense-in-depth on top of explicit human approval,
 * never a substitute for approval.
 */
export function parseBoundedJsonResult(
  raw: Buffer,
  secretValues: readonly Buffer[],
): { output: JsonValue } | { outputError: ResultError } {
  for (const secret of secretValues) {
    if (secret.length < MIN_SECRET_CHECK_BYTES) continue;
    if (raw.includes(secret)) return { outputError: "secret-detected" };
    const encoded = Buffer.from(secret.toString("base64"), "ascii");
    try {
      if (raw.includes(encoded)) return { outputError: "secret-detected" };
    } finally {
      encoded.fill(0);
    }
  }
  if (!isUtf8(raw)) return { outputError: "invalid-json" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    return { outputError: "invalid-json" };
  }
  if (!withinJsonDepth(parsed, MAX_RESULT_JSON_DEPTH)) return { outputError: "invalid-json" };
  return { output: parsed as JsonValue };
}

/**
 * Spawn an approved recipient with stdout captured in memory up to `maxBytes`
 * and stderr directed to a private file descriptor. Buffers are zero-filled
 * before returning; output is validated and returned only on exit 0.
 */
export function runWithBoundedJsonResult(
  command: { path: string; args: string[]; argv0: string },
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    stderrFd: number;
    maxBytes: number;
    secretNames: readonly string[];
    secretValues: readonly Buffer[];
  },
  launched?: () => void,
): Promise<
  { exitCode: number; output?: JsonValue; outputError?: ResultError } | { signal: string }
> {
  return new Promise((settle, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    const forget = () => {
      for (const chunk of chunks) chunk.fill(0);
      chunks.length = 0;
    };
    const child = spawn(command.path, command.args, {
      argv0: command.argv0,
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", options.stderrFd],
      windowsHide: true,
    });
    for (const name of options.secretNames) delete options.env[name];
    child.stdout?.on("data", (chunk: Buffer) => {
      if (tooLarge) {
        chunk.fill(0);
        return;
      }
      size += chunk.length;
      if (size > options.maxBytes) {
        tooLarge = true;
        chunk.fill(0);
        forget();
        return;
      }
      chunks.push(chunk);
    });
    child.once("error", (error) => {
      forget();
      fail(error);
    });
    child.once("spawn", () => launched?.());
    child.once("close", (code, signal) => {
      if (code === null) {
        forget();
        settle({ signal: signal ?? "unknown" });
        return;
      }
      if (code !== 0) {
        forget();
        settle({ exitCode: code });
        return;
      }
      if (tooLarge) {
        forget();
        settle({ exitCode: 0, outputError: "too-large" });
        return;
      }
      const raw = Buffer.concat(chunks);
      forget();
      try {
        const parsed = parseBoundedJsonResult(raw, options.secretValues);
        settle({ exitCode: 0, ...parsed });
      } finally {
        raw.fill(0);
      }
    });
  });
}

function withinJsonDepth(value: unknown, maxDepth: number, depth = 0): boolean {
  if (depth > maxDepth) return false;
  if (Array.isArray(value))
    return value.every((item) => withinJsonDepth(item, maxDepth, depth + 1));
  if (value && typeof value === "object")
    return Object.values(value).every((item) => withinJsonDepth(item, maxDepth, depth + 1));
  return true;
}
