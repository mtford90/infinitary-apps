import { isUtf8 } from "node:buffer";

/** Default byte cap for an approved JSON result returned from a protected command. */
export const DEFAULT_RESULT_MAX_BYTES = 65_536;

/** Hard ceiling for an approved JSON result returned from a protected command (256 KiB). */
export const MAX_RESULT_MAX_BYTES = 262_144;

/** Maximum nesting depth of a returned JSON result. */
export const MAX_RESULT_JSON_DEPTH = 32;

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

export function sameResultSpec(a: ResultSpec | undefined, b: ResultSpec | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return a.format === b.format && a.maxBytes === b.maxBytes;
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

function withinJsonDepth(value: unknown, maxDepth: number, depth = 0): boolean {
  if (depth > maxDepth) return false;
  if (Array.isArray(value))
    return value.every((item) => withinJsonDepth(item, maxDepth, depth + 1));
  if (value && typeof value === "object")
    return Object.values(value).every((item) => withinJsonDepth(item, maxDepth, depth + 1));
  return true;
}
