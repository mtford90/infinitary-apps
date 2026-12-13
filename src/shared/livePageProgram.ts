import { z } from "zod";

/** A direct local-door frame, not a push channel or a replay entry. */
export const LIVE_PAGE_PROGRAM = "inf:own-window:live-page";

const id = z.uuid();
const viewport = z.strictObject({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

const cookies = z.array(
  z.strictObject({
    name: z.string(),
    value: z.string(),
    domain: z.string(),
    hostOnly: z.boolean(),
    path: z.string(),
    secure: z.boolean(),
    httpOnly: z.boolean(),
    expirationDate: z.number().optional(),
    sameSite: z.enum(["unspecified", "no_restriction", "lax", "strict"]),
  }),
);

const askPermission = z.enum([
  "camera",
  "microphone",
  "notifications",
  "clipboard-read",
  "clipboard-write",
]);
export type LivePagePermission = z.infer<typeof askPermission>;

const effect = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("prepared") }),
  z.strictObject({ kind: z.literal("load"), url: z.string().min(1) }),
  z.strictObject({ kind: z.literal("history"), direction: z.enum(["back", "forward"]) }),
  z.strictObject({ kind: z.literal("reload") }),
  z.strictObject({ kind: z.literal("settle") }),
  z.strictObject({ kind: z.literal("resize"), viewport }),
  z.strictObject({ kind: z.literal("clear-storage"), origin: z.string() }),
  z.strictObject({ kind: z.literal("cookies-all") }),
  z.strictObject({ kind: z.literal("cookies-set"), cookies }),
  z.strictObject({ kind: z.literal("cookies-remove"), cookies }),
  z.strictObject({
    kind: z.literal("permission"),
    permission: askPermission,
    origin: z.string(),
    granted: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("revoke-permissions") }),
]);
export type LivePageEffect = z.infer<typeof effect>;

const effectValue = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    status: z.number().int().optional(),
    cookies: cookies.optional(),
  }),
  z.strictObject({ ok: z.literal(false), code: z.string() }),
]);
export type LivePageEffectValue = z.infer<typeof effectValue>;

export const livePageProgramOrder = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("open"),
    browser: id,
    generation: id,
    viewport,
    proxy: z.strictObject({
      host: z.literal("127.0.0.1"),
      port: z.number().int().min(1).max(65535),
      username: z.string().min(1),
      password: z.string().min(1),
    }),
  }),
  z.strictObject({ kind: z.literal("close"), browser: id, generation: id }),
  z.strictObject({ kind: z.literal("effect"), browser: id, generation: id, call: id, effect }),
]);
export type LivePageProgramOrder = z.infer<typeof livePageProgramOrder>;

const livePageRequest = z.strictObject({
  url: z.string().min(1),
  topLevel: z.boolean(),
  page: z.string().optional(),
});
export type LivePageRequest = z.infer<typeof livePageRequest>;

const notice = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("navigated"),
    url: z.string(),
    title: z.string(),
    newDocument: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("title"), title: z.string() }),
  z.strictObject({ kind: z.literal("load-failed"), url: z.string() }),
  z.strictObject({ kind: z.literal("load-finished") }),
  z.strictObject({ kind: z.literal("closed") }),
  z.strictObject({ kind: z.literal("gone"), reason: z.string() }),
]);
export type LivePageNotice = z.infer<typeof notice>;

const sideEffect = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("popup-refused"), url: z.string() }),
  z.strictObject({ kind: z.literal("certificate"), url: z.string(), code: z.string() }),
  z.strictObject({ kind: z.literal("sign-in-box"), url: z.string() }),
  z.strictObject({ kind: z.literal("client-certificate"), url: z.string() }),
  z.strictObject({ kind: z.literal("passkey"), url: z.string() }),
  z.strictObject({
    kind: z.literal("download-cancelled"),
    url: z.string(),
    name: z.string(),
    bytes: z.number().nonnegative(),
  }),
]);
export type LivePageSideEffect = z.infer<typeof sideEffect>;

export const livePageProgramReply = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("opened"),
    browser: id,
    generation: id,
    endpoint: z
      .string()
      .regex(/^ws:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[a-f0-9]{64}\/[A-Za-z0-9_%.-]+$/),
  }),
  z.strictObject({ kind: z.literal("refused"), browser: id, generation: id }),
  z.strictObject({
    kind: z.literal("side-effect"),
    browser: id,
    generation: id,
    effect: sideEffect,
  }),
  z.strictObject({
    kind: z.literal("popup"),
    browser: id,
    generation: id,
    child: id,
    url: z.string(),
  }),
  z.strictObject({ kind: z.literal("notice"), browser: id, generation: id, notice }),
  z.strictObject({
    kind: z.literal("effect-result"),
    browser: id,
    generation: id,
    call: id,
    result: effectValue,
  }),
  z.strictObject({
    kind: z.literal("request"),
    browser: id,
    generation: id,
    request: livePageRequest,
  }),
]);
export type LivePageProgramReply = z.infer<typeof livePageProgramReply>;
