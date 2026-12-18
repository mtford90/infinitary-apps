import { z } from "zod";
import {
  botEditSchema,
  botIdSchema,
  botMessageSchema,
  botPageArgsSchema,
  botPageSchema,
  botResultSchema,
  botsListSchema,
} from "../bots";
import { webhookAnswer, webhookRequest } from "../botWebhooks";
import type { ChannelDeclaration } from "./common";

/**
 * Bots (docs/bots.md): kept where the first mate lives, like Automation's
 * rules, so a Mac that controls it and a phone read and change the same
 * bots, and each reaches views.
 */
export const botChannels = {
  "inf:bots:webhook": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([webhookRequest]),
    response: webhookAnswer,
  },
  "inf:bots:list": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([]),
    response: botsListSchema,
  },
  "inf:bots:page": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([botPageArgsSchema]),
    response: botPageSchema,
  },
  "inf:bots:edit": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([botEditSchema]),
    response: botResultSchema,
  },
  "inf:bots:delete": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([botIdSchema]),
    response: botResultSchema,
  },
  "inf:bots:message": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([botMessageSchema]),
    response: botResultSchema,
  },
} as const satisfies Record<string, ChannelDeclaration>;
