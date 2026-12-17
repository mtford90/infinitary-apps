import type { PanelBot, PanelProps } from "@infinitary/contracts";
import { focusWithRing, Row } from "@infinitary/ui";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from "react";
import * as m from "./messages.generated";
import styles from "./panel.css";
import { BOT_STATUS_TONES, botCardId, botStatusWords } from "./words";

/**
 * The Bots panel (docs/bots.md, "The Bots panel"): an ordinary panel folder
 * right under Tasks on the right rail, registered only while a bot is
 * saved. It reads `bots.list` and lists each bot with its state, its name,
 * the computer it lives on and how many cards wait for the captain; its
 * header counts the bots at work and the cards waiting.
 *
 * A row is a pointing gesture: a click or Enter puts the bot's page up on
 * the stack (`cards/bot.tsx`), and nothing runs. The rows are one Tab stop,
 * ↑ ↓ Home End move between them, and F6 brings focus here (`asks.onFocus`).
 */
export default function BotsPanel({ reads, rail, asks, cards }: PanelProps) {
  const [bots, setBots] = useState<PanelBot[] | null>(null);
  const [stop, setStop] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => reads.subscribe("bots.list", (list) => setBots(list.bots)), [reads]);

  useEffect(() => {
    if (!rail || bots === null) return;
    if (bots.length === 0) {
      rail.show(false, m.botsPanelEmpty());
      rail.summarize(null);
      return;
    }
    rail.show(true);
    const working = bots.filter((bot) => bot.status === "working").length;
    const waiting = bots.reduce((sum, bot) => sum + bot.needsYou.length, 0);
    rail.summarize([
      { text: m.botsPanelCount({ count: bots.length }) },
      ...(working > 0 ? [{ text: m.botsPanelWorkingCount({ count: working }) }] : []),
      ...(waiting > 0 ? [{ text: m.botsPanelNeedsCount({ count: waiting }), strong: true }] : []),
    ]);
  }, [rail, bots]);

  useEffect(
    () =>
      asks.onFocus(() => {
        const row = rootRef.current?.querySelector<HTMLElement>('[tabindex="0"]');
        if (row) focusWithRing(row);
      }),
    [asks],
  );

  const shown = bots ?? [];
  const ids = shown.map((bot) => bot.id);
  const current = ids.includes(stop ?? "") ? stop : (ids[0] ?? null);

  const open = (bot: PanelBot) =>
    void cards
      .emit({
        id: botCardId(bot.id),
        view: "bot",
        title: bot.name,
        width: "wide",
        height: "fill",
        data: { id: bot.id },
      })
      .catch(() => undefined);

  const onKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const at = ids.indexOf(current ?? "");
    const next =
      event.key === "ArrowDown"
        ? Math.min(ids.length - 1, at + 1)
        : event.key === "ArrowUp"
          ? Math.max(0, at - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? ids.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    const id = ids[next];
    if (!id) return;
    setStop(id);
    const row = rootRef.current?.querySelector<HTMLElement>(
      `[data-bot-row="${CSS.escape(id)}"] button`,
    );
    if (row) focusWithRing(row);
  };

  return (
    <div ref={rootRef} className="fm-bots-panel" data-bots-panel="">
      <style>{styles}</style>
      <ul className="fm-bots-panel-list" aria-label={m.botsPanelListLabel()}>
        {shown.map((bot) => {
          const needs = bot.needsYou.length;
          const trailing =
            needs > 0
              ? m.botsPanelRowTrailing({ computer: bot.computerName, count: needs })
              : bot.computerName;
          return (
            <li key={bot.id} data-bot-row={bot.id} data-bot-status={bot.status}>
              <Row
                title={bot.name}
                tone={BOT_STATUS_TONES[bot.status]}
                toneLabel={botStatusWords(bot.status)}
                trailing={trailing}
                tabIndex={bot.id === current ? 0 : -1}
                ariaLabel={m.botsPanelRowLabel({
                  name: bot.name,
                  status: botStatusWords(bot.status),
                  computer: bot.computerName,
                  count: needs,
                })}
                rest={bot.purpose}
                onFocus={() => setStop(bot.id)}
                onKeyDown={onKey}
                onClick={() => open(bot)}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
