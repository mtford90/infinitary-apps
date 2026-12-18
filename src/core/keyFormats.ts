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
  // Google's OAuth client secret, which a person may bring to the Google
  // integration (docs/secrets.md).
  googleClientSecret: /\bGOCSPX-[A-Za-z0-9_-]+/g,
  // A Google API key is always AIza and 35 more characters; the exact length
  // keeps a word that only starts with AIza readable.
  googleApiKey: /\bAIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
} as const;

/** What a key a signed-in task browser hides reads as, in place. */
export const KEY_HIDDEN = "[key hidden]";

export function hideKeys(text: string): string {
  let out = text;
  for (const pattern of Object.values(KEY_FORMATS)) out = out.replace(pattern, KEY_HIDDEN);
  return out;
}

/** Each format with its word edges (`\b`) taken out, which `keyStretches` checks itself. */
const EDGED = Object.values(KEY_FORMATS).map((format) => ({
  pattern: new RegExp(format.source.replace(/\\b/g, ""), "g"),
  starts: format.source.startsWith("\\b"),
  ends: format.source.endsWith("\\b"),
}));

const isWord = (character: string | undefined): boolean =>
  character !== undefined && /\w/.test(character);

/**
 * Where keys show in a text, in order and merged where they touch or overlap: each a start and an
 * end. The text is one a page lays out as one line of words, such as the runs of one block it
 * styles apart joined as drawn, so a key drawn in parts is found whole and ends where its words do.
 * `edges` are where one run of the line meets the next: a key may start or end there as at a
 * word's edge, since joined to the word before it a key's first run no longer starts a word.
 */
export function keyStretches(
  text: string,
  edges: ReadonlySet<number> = new Set(),
): { from: number; to: number }[] {
  const edge = (at: number) => edges.has(at) || isWord(text[at - 1]) !== isWord(text[at]);
  const found: { from: number; to: number }[] = [];
  for (const { pattern, starts, ends } of EDGED) {
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const to = match.index + match[0].length;
      if ((starts && !edge(match.index)) || (ends && !edge(to)))
        pattern.lastIndex = match.index + 1;
      else found.push({ from: match.index, to });
    }
  }
  found.sort((one, other) => one.from - other.from);
  const merged: { from: number; to: number }[] = [];
  for (const stretch of found) {
    const last = merged[merged.length - 1];
    if (last && stretch.from <= last.to) last.to = Math.max(last.to, stretch.to);
    else merged.push({ ...stretch });
  }
  return merged;
}
