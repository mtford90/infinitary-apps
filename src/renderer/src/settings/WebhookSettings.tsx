import type { BotsList, BotView } from "@shared/bots";
import type { WebhookRequest } from "@shared/botWebhooks";
import * as m from "@shared/i18n/messages.generated";
import { useEffect, useState } from "react";
import { Button, Input } from "../design";
import { appReadExecutor } from "../plugins/reads/appExecutor";
import { ROW_GAP, SettingError } from "./settingRows";

export const WEBHOOK_ITEM = "webhook:";

/** Pointing here may come from any panel. Only a press in Settings may mint a key or put one on this window's clipboard. */
export function WebhookSettings({
  item,
  select,
}: {
  item: string;
  select: (id: string | null) => void;
}) {
  const [id, rule] = item.split(":");
  const [bot, setBot] = useState<BotView>();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(
    () =>
      appReadExecutor().subscribe(
        "bots.list",
        {},
        {
          onValue: (value) => setBot((value as BotsList).bots.find((b) => b.id === id)),
          onError: () => setBot(undefined),
        },
      ),
    [id],
  );
  if (!bot) return null;
  const title = bot.rules.find((r) => r.id === rule)?.name;
  const computer = bot.computerName;
  async function act(request: WebhookRequest) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await window.infinitary.automation.webhook(request);
      if (request.kind === "copy") {
        if (!answer.url) throw new Error();
        await navigator.clipboard.writeText(answer.url);
        setCopied(true);
      } else select(request.kind === "add" ? `${WEBHOOK_ITEM}${id}:${answer.rule}` : null);
    } catch {
      setError(m.botsWebhookError({ computer }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      data-webhook-settings=""
      style={{ display: "grid", gap: ROW_GAP, overflowWrap: "anywhere" }}
    >
      <strong>{title ?? m.botsWebhookRule({ name: bot.name })}</strong>
      <span>{m.botsWebhookExplain({ computer })}</span>
      {rule ? (
        <>
          <Button
            data-webhook-copy=""
            variant="primary"
            disabled={busy}
            onClick={() => void act({ kind: "copy", bot: bot.id, rule })}
          >
            {copied ? m.cardNoteCopied() : m.botsWebhookCopy()}
          </Button>
          <span style={{ color: "var(--fg-3)" }}>{m.botsWebhookRevokeHint()}</span>
          <Button
            data-webhook-revoke=""
            variant="secondary"
            disabled={busy}
            onClick={() => void act({ kind: "revoke", bot: bot.id, rule })}
          >
            {m.botsWebhookRevoke()}
          </Button>
        </>
      ) : (
        <>
          <Input
            value={label}
            maxLength={60}
            placeholder={m.botsWebhookLabel()}
            aria-label={m.botsWebhookLabel()}
            onChange={(event) => setLabel(event.target.value)}
          />
          <Button
            data-webhook-enable=""
            variant="primary"
            disabled={busy}
            onClick={() => void act({ kind: "add", bot: bot.id, computer: bot.computer, label })}
          >
            {m.botsWebhookEnable()}
          </Button>
        </>
      )}
      <SettingError error={error} />
    </div>
  );
}
