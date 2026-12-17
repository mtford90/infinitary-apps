import { randomBytes, randomUUID } from "node:crypto";
import {
  WEBHOOK_EVENT,
  WEBHOOK_SOURCE,
  type WebhookAnswer,
  type WebhookRequest,
} from "@shared/botWebhooks";
import * as m from "@shared/i18n/messages.generated";
import { fenced } from "@shared/outsideData";
import type { Computer } from "../computers/computers";
import { contractChange } from "../connection/contractChanges";
import { KeyedTurns } from "../keyedTurns";
import type { EventLook, Scheduler } from "../orchestrator/scheduler";
import type { BotStore, KeptBot } from "./botStore";

export type WebhookComputers = {
  at: (id: string | null) => Pick<Computer, "supports" | "webhook">;
};

const CHANGE = contractChange("bot-webhooks");

/** The home owns the rule and a non-secret address id. Only the selected computer holds the key and unacknowledged bodies. */
export class Webhooks {
  private readonly changes = new KeyedTurns();
  constructor(
    private readonly store: BotStore,
    private readonly scheduler: Pick<Scheduler, "create" | "cancel" | "placed" | "update">,
    private readonly at: (computer: string) => Pick<Computer, "supports" | "webhook">,
  ) {}

  private door(bot: KeptBot) {
    const computer = this.at(bot.computer);
    if (!computer.supports(CHANGE) || !computer.webhook)
      throw new Error("Webhook receiver unavailable.");
    return computer.webhook;
  }

  change(request: WebhookRequest): Promise<WebhookAnswer> {
    return this.changes.run(request.bot, async () => {
      const bot = this.store.get(request.bot);
      if (!bot) throw new Error("Unknown bot.");
      const ask = this.door(bot);
      if (request.kind === "add") {
        if (request.computer !== bot.computer) throw new Error("Bot computer changed.");
        const address = randomUUID();
        const name = request.label
          ? m.botsWebhookNamedRule({ name: bot.name, label: request.label })
          : m.botsWebhookRule({ name: bot.name });
        // Save the binding before opening the door. A lost answer leaves a visible, revocable rule, never an invisible live address.
        const rule = this.scheduler.create(
          { kind: "event", integration: WEBHOOK_SOURCE, event: WEBHOOK_EVENT, filter: { address } },
          m.botsWebhookEvent(),
          true,
          name,
          undefined,
          { draft: true, botAddress: true },
        );
        this.store.update(bot.id, (b) => ({
          ...b,
          rules: [...b.rules, rule.id],
          hooks: [...(b.hooks ?? []), { rule: rule.id, address }],
        }));
        try {
          await ask({ kind: "open", address });
          this.scheduler.update(rule.id, {}, { enable: true });
          if (!(await this.scheduler.placed(rule.id)))
            throw new Error("Webhook rule could not listen.");
        } catch (error) {
          if (
            await ask({ kind: "revoke", address }).then(
              () => true,
              () => false,
            )
          )
            this.forget(bot.id, rule.id);
          throw error;
        }
        return { rule: rule.id };
      }
      const hook = bot.hooks?.find((h) => h.rule === request.rule);
      if (!hook) throw new Error("Unknown webhook.");
      const reply = await ask({ kind: request.kind, address: hook.address });
      if (request.kind === "copy") {
        if (!reply.url) throw new Error("Webhook address unavailable.");
        return { rule: hook.rule, url: reply.url };
      }
      this.forget(bot.id, hook.rule);
      return { rule: hook.rule };
    });
  }

  private forget(id: string, rule: string) {
    this.scheduler.cancel(rule, { botAddress: true });
    this.store.update(id, (b) => ({
      ...b,
      rules: b.rules.filter((r) => r !== rule),
      hooks: (b.hooks ?? []).filter((h) => h.rule !== rule),
    }));
  }

  async look(rule: string, address: string | undefined, cursor: string | null): Promise<EventLook> {
    const bot = this.store.targetOf(rule);
    if (!bot || !address || !bot.hooks?.some((h) => h.rule === rule && h.address === address))
      throw new Error("No bot owns this address.");
    const answer = await this.door(bot)({
      kind: "next",
      address,
      cursor: cursor === null ? null : Number(cursor),
    });
    if (answer.cursor === undefined) throw new Error("Webhook receiver did not answer.");
    const { call } = answer;
    return {
      cursor: String(answer.cursor),
      items: call
        ? [
            {
              id: `${address}:${answer.cursor}`,
              summary: fenced(call.body, {
                label: "webhook-data",
                value: randomBytes(8).toString("hex"),
                at: call.at,
              }),
            },
          ]
        : [],
    };
  }
}
