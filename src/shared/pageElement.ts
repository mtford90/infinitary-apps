import { z } from "zod";

/**
 * One element of a task's page the captain picked with Point at's Part of the page
 * (docs/task-browser.md, "Picking an element"): what a crewmate needs to find it
 * in the page's code, read by the host from the page itself and checked again in
 * the core before it reaches anyone.
 *
 * The budgets, the safe attribute names and the secret patterns are ported from
 * Orca's element grab (stablyai/orca, `src/shared/browser/element-grab/
 * browser-grab-types.ts`, MIT, copyright Lovecast Inc.; its notice is in NOTICE).
 */

/** The most each part of a pick holds; a longer one is cut and ends in `TRUNCATED`. */
export const ELEMENT_BUDGET = {
  text: 200,
  html: 4_096,
  selector: 700,
  path: 900,
  react: 500,
  source: 500,
  label: 160,
  style: 200,
} as const;

/** What ends a part the budget cut, as Orca's checks end one. */
export const TRUNCATED = " (truncated)";

/** Only these attributes, and `aria-*` but a value's (`ELEMENT_VALUE_ATTRIBUTE_NAMES`), are read into a pick's HTML. */
export const ELEMENT_SAFE_ATTRIBUTE_NAMES: ReadonlySet<string> = new Set([
  "id",
  "class",
  "name",
  "type",
  "role",
  "href",
  "src",
  "alt",
  "title",
  "placeholder",
  "for",
  "action",
  "method",
]);

/** `aria-*` attributes that carry a control's current value, which a pick's HTML never keeps. */
export const ELEMENT_VALUE_ATTRIBUTE_NAMES: ReadonlySet<string> = new Set([
  "aria-valuenow",
  "aria-valuetext",
]);

/**
 * A value holding one of these reads `[redacted]`: credential-shaped names, never broad words
 * such as code or state that ordinary class names use.
 */
export const ELEMENT_SECRET_PATTERNS: readonly string[] = [
  "access_token",
  "auth_token",
  "api_key",
  "apikey",
  "client_secret",
  "oauth_state",
  "x-amz-",
  "session_id",
  "sessionid",
  "csrf",
  "secret",
  "password",
  "passwd",
];

export const REDACTED = "[redacted]";

/** The computed styles a pick carries, by their names in a style declaration. */
export const ELEMENT_STYLES = [
  "display",
  "position",
  "width",
  "height",
  "margin",
  "padding",
  "color",
  "background-color",
  "border",
  "border-radius",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "text-align",
  "z-index",
] as const;

const cut = (max: number) => z.string().max(max + TRUNCATED.length);

/** A box in the page's own pixels. */
const pageBoxSchema = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
});

export const pageElementSchema = z.object({
  /** The element's tag, lowercase. */
  tag: z.string().max(50),
  /** A CSS selector that finds it on the page, the shortest the page makes unique. */
  selector: cut(ELEMENT_BUDGET.selector),
  /** Its place among its ancestors, by each one's id, label, role or class. */
  path: cut(ELEMENT_BUDGET.path),
  /** Its HTML with safe attributes only, and nothing typed into a field or an editable part. */
  html: cut(ELEMENT_BUDGET.html),
  /** The words it shows, outside any field or editable part. */
  text: cut(ELEMENT_BUDGET.text),
  /** Its role and name as the page's outline reads them. */
  role: z.string().max(64),
  name: z.string().max(240),
  box: pageBoxSchema,
  styles: z.partialRecord(z.enum(ELEMENT_STYLES), cut(ELEMENT_BUDGET.style)),
  /** The React components around it, outermost first, where the page is a React development build. */
  react: cut(ELEMENT_BUDGET.react).optional(),
  /** The source file and line that drew it, where the page's build says. */
  source: cut(ELEMENT_BUDGET.source).optional(),
});
export type PageElement = z.infer<typeof pageElementSchema>;
export type PageBox = z.infer<typeof pageBoxSchema>;

/** Which element of the page a pick or a step starts from: the browser's own number for it, and its frame. */
export const pageElementRefSchema = z.object({
  node: z.number().int().positive(),
  frame: z.string().min(1).max(64),
});
export type PageElementRef = z.infer<typeof pageElementRefSchema>;

export const PAGE_ELEMENT_STEPS = ["parent", "child", "previous", "next"] as const;
export type PageElementStep = (typeof PAGE_ELEMENT_STEPS)[number];

/**
 * The page's document the held picture shows, as the outline's read named it (`document` on
 * `taskBrowserPlacesSchema`): an ask is answered only while the page still shows that document.
 */
const heldDocument = { document: z.string().min(1).max(64) };

/** What Part of the page asks of a page: the element under a point, one a step away, or a pick's whole read. */
export const pageElementAskSchema = z.union([
  z.object({
    ...heldDocument,
    at: z.object({
      x: z.number().finite().nonnegative().max(10_000),
      y: z.number().finite().nonnegative().max(10_000),
    }),
  }),
  z.object({ ...heldDocument, from: pageElementRefSchema, step: z.enum(PAGE_ELEMENT_STEPS) }),
  z.object({ ...heldDocument, pick: pageElementRefSchema }),
]);
export type PageElementAsk = z.infer<typeof pageElementAskSchema>;
/** An ask without the document it names, which the view adds from the held page. */
export type PageElementQuestion = PageElementAsk extends infer Ask
  ? Ask extends unknown
    ? Omit<Ask, "document">
    : never
  : never;

/**
 * The element an ask found, with the size the page is laid out at, its box in the page's own
 * pixels and a short label to light it with; a pick also carries its whole read. Or nothing there:
 * no element under the point, none a step away, or a page that could not be read.
 */
export const pageElementAnswerSchema = z.union([
  z.object({
    ok: z.literal(true),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    ref: pageElementRefSchema,
    box: pageBoxSchema,
    label: cut(ELEMENT_BUDGET.label),
    element: pageElementSchema.optional(),
  }),
  z.object({ ok: z.literal(false) }),
]);
export type PageElementAnswer = z.infer<typeof pageElementAnswerSchema>;
