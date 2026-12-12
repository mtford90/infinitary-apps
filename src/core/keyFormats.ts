/**
 * Key formats a service issues, each recognizable by its own prefix or
 * frame: the one owner both the diagnostics redaction
 * (`observe/redact.ts`) and a signed-in task browser
 * (docs/task-browser.md, "A signed-in page") read. An explicit list, never
 * a completeness claim: a key in a format not here is not found, and adding
 * a format is a decision of its own each time (docs/secrets.md).
 *
 * Each pattern is global, for `String.replace`; never call `test` on one,
 * which keeps its place between calls.
 */
export const KEY_FORMATS = {
  anthropic: /\bsk-ant-[A-Za-z0-9_-]+/g,
  openai: /\bsk-[A-Za-z0-9_-]{10,}/g,
  xai: /\bxai-[A-Za-z0-9_-]+/g,
  // GitHub's sign-in shapes: the app's own OAuth sign-in (gho_), a user's
  // app sign-in (ghu_), a server's (ghs_), a refresh (ghr_), a personal one.
  github: /\bgh[opusr]_[A-Za-z0-9]+/g,
  githubPat: /\bgithub_pat_[A-Za-z0-9_]+/g,
  gitlab: /\bglpat-[A-Za-z0-9_-]+/g,
  // An Atlassian API token, Bitbucket's sign-in.
  atlassian: /\bATATT[A-Za-z0-9_=-]+/g,
  privateKey: /-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g,
  awsKeyId: /\bAKIA[0-9A-Z]{16}\b/g,
  slack: /\bxox[abprs]-[A-Za-z0-9-]+/g,
} as const;

/** What a key a signed-in task browser hides reads as, in place. */
export const KEY_HIDDEN = "[key hidden]";

export function hideKeys(text: string): string {
  let out = text;
  for (const pattern of Object.values(KEY_FORMATS)) out = out.replace(pattern, KEY_HIDDEN);
  return out;
}

/**
 * How far past a run's start a key starting there is read: past any key but a private one, which
 * needs no word's start and is read in the runs joined.
 */
const KEY_REACH = 4096;

/**
 * Words a page draws in several runs, in the order it draws them, such as each text of an
 * element or the parts of a line it styles apart, with every key hidden in place: a key drawn
 * across runs too. Each run is read alone; the runs as one text, so a key drawn in parts is found
 * whole; and that text from each run's start, so a key starting a run right after another run's
 * words still starts a word. A key reads as `KEY_HIDDEN` in the run it starts in, and its parts
 * in later runs are left out.
 */
export function hideKeysInRuns(runs: readonly string[]): string[] {
  const starts: number[] = [];
  let length = 0;
  for (const run of runs) {
    starts.push(length);
    length += run.length;
  }
  const joined = runs.join("");
  const hidden = new Uint8Array(length);
  for (const pattern of Object.values(KEY_FORMATS)) {
    for (const found of joined.matchAll(pattern))
      hidden.fill(1, found.index, found.index + found[0].length);
    const fromStart = new RegExp(pattern.source, "y");
    runs.forEach((run, index) => {
      const start = starts[index] ?? 0;
      for (const found of run.matchAll(pattern))
        hidden.fill(1, start + found.index, start + found.index + found[0].length);
      fromStart.lastIndex = 0;
      const found = fromStart.exec(joined.slice(start, start + KEY_REACH));
      if (found) hidden.fill(1, start, start + found[0].length);
    });
  }
  let inKey = false;
  return runs.map((run, index) => {
    const start = starts[index] ?? 0;
    if (!hidden.subarray(start, start + run.length).includes(1)) {
      if (run) inKey = false;
      return run;
    }
    let out = "";
    for (let at = 0; at < run.length; at += 1) {
      if (!hidden[start + at]) {
        out += run[at];
        inKey = false;
      } else if (!inKey) {
        out += KEY_HIDDEN;
        inKey = true;
      }
    }
    return out;
  });
}
