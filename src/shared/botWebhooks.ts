import { z } from "zod";
import { botIdSchema } from "./bots";

export const WEBHOOK_SOURCE = "infinitary";
export const WEBHOOK_EVENT = "webhook_call";
export const WEBHOOK_PORT = 8443;
export const WEBHOOK_BYTES = 4096;

/** Only the trusted window asks for a credential. A rule's id and address reference are public, never its key. */
export const webhookRequest = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("add"),
    bot: botIdSchema,
    computer: z.string(),
    label: z.string().trim().max(60),
  }),
  z.strictObject({ kind: z.literal("copy"), bot: botIdSchema, rule: z.string() }),
  z.strictObject({ kind: z.literal("revoke"), bot: botIdSchema, rule: z.string() }),
]);
export type WebhookRequest = z.infer<typeof webhookRequest>;
export const webhookAnswer = z.strictObject({ rule: z.string(), url: z.string().optional() });
export type WebhookAnswer = z.infer<typeof webhookAnswer>;

const address = z.uuid();
export const webhookOrder = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("open"), address }),
  z.strictObject({ kind: z.literal("copy"), address }),
  z.strictObject({ kind: z.literal("revoke"), address }),
  z.strictObject({
    kind: z.literal("next"),
    address,
    cursor: z.number().int().nonnegative().nullable(),
  }),
]);
export const webhookReply = z.strictObject({
  url: z.string().optional(),
  cursor: z.number().int().optional(),
  call: z.strictObject({ at: z.number().int(), body: z.string().max(WEBHOOK_BYTES) }).optional(),
});
export type WebhookOrder = z.infer<typeof webhookOrder>;
export type WebhookReply = z.infer<typeof webhookReply>;
export type WebhookPort = (order: WebhookOrder) => Promise<WebhookReply>;
