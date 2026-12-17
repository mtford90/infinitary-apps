import type {
  PanelAutomationRule,
  PanelBotChatLine,
  PanelBotPage,
  PanelProps,
} from "@infinitary/contracts";
import {
  automationNextWords,
  automationRuleTitle,
  automationWhenWords,
  Button,
  Empty,
  feedRelativeAge,
  focusWithRing,
  Row,
  useMinute,
} from "@infinitary/ui";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from "react";
import styles from "../bot.css";
import * as m from "../messages.generated";
import { botStatusWords } from "../words";

/**
 * A bot's page (docs/bots.md, "A bot's page"): the Bots panel's one card
 * view, put up by a row's click or Enter. Under the bot's name, purpose and
 * computer, three tabs:
 *
 * - Chat: the bot's one standing conversation, oldest first, with what waits
 *   for the captain above it (Needs you, each row opening its task's card)
 *   and a message box below it. Enter sends (Shift+Enter is a new line) as
 *   `bot-message`, the same catalog line the first mate uses.
 * - Memory: the files of its memory folder in the personal workspace, and
 *   the one chosen, read-only.
 * - Triggers: the Automation rules whose runs go to it, each opening its
 *   sheet in Settings → Automation. Credential controls point there too;
 *   no panel can handle a key.
 *
 * The tab and the file shown are the card's kept place (`card.keep`). ← →
 * move between tabs; ↑ ↓ move within a list.
 */

type Tab = "chat" | "memory" | "triggers";
const TABS: readonly Tab[] = ["chat", "memory", "triggers"];

type Place = { tab: Tab; file?: string };

/** Words the captain sent that the chat has not read back yet, shown meanwhile. */
type Pending = { at: number; text: string };

function placeOf(kept: unknown): Place {
  const value = (kept ?? {}) as { tab?: unknown; file?: unknown };
  const tab = TABS.includes(value.tab as Tab) ? (value.tab as Tab) : "chat";
  return typeof value.file === "string" ? { tab, file: value.file } : { tab };
}

function tabWords(tab: Tab): string {
  switch (tab) {
    case "chat":
      return m.botsPanelTabChat();
    case "memory":
      return m.botsPanelTabMemory();
    case "triggers":
      return m.botsPanelTabTriggers();
  }
}

function fromWords(line: PanelBotChatLine, name: string): string {
  switch (line.from) {
    case "captain":
      return m.botsPanelFromYou();
    case "firstmate":
      return m.botsPanelFromFirstmate();
    case "bot":
      return name;
    case "rule":
      return m.botsPanelFromRule();
  }
}

/** ↑ ↓ Home End over the buttons under `root` marked `selector`. */
function moveIn(
  root: HTMLElement | null,
  selector: string,
  event: ReactKeyboardEvent<HTMLElement>,
) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const all = [...(root?.querySelectorAll<HTMLElement>(selector) ?? [])];
  const at = all.indexOf(event.target as HTMLElement);
  if (at < 0) return;
  const next =
    event.key === "ArrowDown"
      ? Math.min(all.length - 1, at + 1)
      : event.key === "ArrowUp"
        ? Math.max(0, at - 1)
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? all.length - 1
            : -1;
  if (next < 0) return;
  event.preventDefault();
  const target = all[next];
  if (target) focusWithRing(target);
}

export default function BotCard({ card, reads, point, settings }: PanelProps) {
  const id = String((card?.data as { id?: unknown } | undefined)?.id ?? "");
  const [place, setPlace] = useState<Place>(() => placeOf(card?.kept));
  const [page, setPage] = useState<PanelBotPage | null>(null);
  const [rules, setRules] = useState<PanelAutomationRule[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<Pending[]>([]);
  const [said, setSaid] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLOListElement>(null);
  const now = useMinute();

  useEffect(() => {
    if (!id) return;
    return reads.subscribe("bots.page", place.file ? { id, file: place.file } : { id }, (value) =>
      setPage(value),
    );
  }, [reads, id, place.file]);

  useEffect(() => reads.subscribe("automation.list", (list) => setRules(list.rules)), [reads]);

  const keep = (next: Place) => {
    setPlace(next);
    void card?.keep(next).catch(() => undefined);
  };

  // A line the chat now holds is no longer pending.
  const chat = page?.chat ?? [];
  const waiting = pending.filter(
    (one) =>
      !chat.some(
        (line) => line.from === "captain" && line.text === one.text && line.at >= one.at - 60_000,
      ),
  );

  // Newest at the bottom, in view, as a conversation reads.
  const shownCount = chat.length + waiting.length;
  useEffect(() => {
    if (place.tab !== "chat") return;
    const list = chatRef.current;
    if (list && shownCount >= 0) list.scrollTop = list.scrollHeight;
  }, [place.tab, shownCount]);

  if (!page) {
    return (
      <div className="fm-bot" data-bot-page="">
        <style>{styles}</style>
        <Empty>{m.botsPanelLoading()}</Empty>
      </div>
    );
  }
  const { bot, memory } = page;

  const send = async () => {
    const text = draft.trim();
    if (!text || sending || !settings) return;
    setSending(true);
    setSaid(null);
    try {
      const result = await settings.change("bot-message", { bot: bot.id, text });
      if (result.ok) {
        setPending((list) => [...list, { at: Date.now(), text }]);
        setDraft("");
      } else setSaid(result.text);
    } catch (error) {
      setSaid(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  };

  const onTabKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const at = TABS.indexOf(place.tab);
    const next = TABS[(at + (event.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    if (!next) return;
    keep({ ...place, tab: next });
    const button = rootRef.current?.querySelector<HTMLElement>(`[data-bot-tab="${next}"]`);
    if (button) focusWithRing(button);
  };

  const byId = new Map(rules.map((rule) => [rule.id, rule]));

  return (
    <div ref={rootRef} className="fm-bot" data-bot-page={bot.id}>
      <style>{styles}</style>
      <header className="fm-bot-head">
        <p className="fm-bot-purpose">{bot.purpose}</p>
        <p className="fm-bot-facts">
          <span data-bot-status={bot.status}>{botStatusWords(bot.status)}</span>
          <span>{m.botsPanelLivesOn({ computer: bot.computerName })}</span>
          <span className="inf-mono">{m.botsPanelRunbook({ runbook: bot.runbook })}</span>
          {bot.model && <span className="inf-mono">{bot.model}</span>}
        </p>
      </header>
      <div className="fm-bot-tabs" role="tablist" aria-label={m.botsPanelTabsLabel()}>
        {TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={place.tab === tab}
            aria-controls={`bot-pane-${tab}`}
            tabIndex={place.tab === tab ? 0 : -1}
            data-bot-tab={tab}
            onClick={() => keep({ ...place, tab })}
            onKeyDown={onTabKey}
          >
            {tabWords(tab)}
          </button>
        ))}
      </div>

      {place.tab === "chat" && (
        <section
          id="bot-pane-chat"
          role="tabpanel"
          className="fm-bot-pane fm-bot-chat"
          data-bot-pane="chat"
        >
          {bot.needsYou.length > 0 && (
            <section className="fm-bot-needs" aria-labelledby="bot-needs-heading" data-bot-needs="">
              <h3 id="bot-needs-heading" className="fm-bot-heading">
                {m.botsPanelNeedsHeading()}
              </h3>
              <ul className="fm-bot-list">
                {bot.needsYou.map((need) => (
                  <li key={need.cardId} data-bot-need={need.cardId}>
                    <Row
                      title={need.title}
                      tone="captain"
                      toneLabel={m.botsPanelStatusWaiting()}
                      tabIndex={0}
                      ariaLabel={m.botsPanelNeedLabel({ title: need.title })}
                      onClick={() => void point.openTask(need.taskId).catch(() => false)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}
          <ol
            ref={chatRef}
            className="fm-bot-lines"
            aria-label={m.botsPanelChatLabel()}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is a stop of its own, so the keyboard can scroll it
            tabIndex={0}
          >
            {chat.length === 0 && waiting.length === 0 && (
              <li className="fm-bot-said">{m.botsPanelChatEmpty({ name: bot.name })}</li>
            )}
            {chat.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the chat only grows at its end and never reorders, and two lines may share a time
              <li key={`${line.at}-${index}`} className="fm-bot-line" data-bot-line={line.from}>
                <p className="fm-bot-line-head">
                  <strong>{fromWords(line, bot.name)}</strong>
                  <span className="fm-bot-line-age">{feedRelativeAge(line.at, now)}</span>
                </p>
                <p className="fm-bot-line-text">{line.text}</p>
                {line.task && (
                  <button
                    type="button"
                    className="fm-bot-line-open"
                    onClick={() => void point.openRecord(line.task ?? "").catch(() => false)}
                  >
                    {m.botsPanelOpenTask()}
                  </button>
                )}
              </li>
            ))}
            {waiting.map((one) => (
              <li
                key={`pending-${one.at}`}
                className="fm-bot-line"
                data-bot-line="captain"
                data-bot-pending=""
              >
                <p className="fm-bot-line-head">
                  <strong>{m.botsPanelFromYou()}</strong>
                  <span className="fm-bot-line-age">{m.botsPanelSending()}</span>
                </p>
                <p className="fm-bot-line-text">{one.text}</p>
              </li>
            ))}
          </ol>
          <form
            className="fm-bot-compose"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <label className="fm-bot-compose-label" htmlFor="bot-message">
              {m.botsPanelMessageLabel({ name: bot.name })}
            </label>
            <textarea
              id="bot-message"
              className="fm-bot-compose-field"
              data-bot-message=""
              rows={2}
              maxLength={4000}
              value={draft}
              placeholder={m.botsPanelMessagePlaceholder()}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            <Button
              size="sm"
              variant="primary"
              pending={sending}
              disabled={!draft.trim()}
              onClick={() => void send()}
            >
              {m.botsPanelSend()}
            </Button>
          </form>
          {said && (
            <p className="fm-bot-said" role="alert" data-bot-refused="">
              {said}
            </p>
          )}
        </section>
      )}

      {place.tab === "memory" && (
        <section
          id="bot-pane-memory"
          role="tabpanel"
          className="fm-bot-pane fm-bot-memory"
          data-bot-pane="memory"
        >
          <p className="fm-bot-said inf-mono">{bot.memory}</p>
          {memory.state === "missing" ? (
            <Empty>{m.botsPanelMemoryMissing()}</Empty>
          ) : memory.files.length === 0 ? (
            <Empty>{m.botsPanelMemoryEmpty()}</Empty>
          ) : (
            <div className="fm-bot-memory-body">
              <ul className="fm-bot-list" aria-label={m.botsPanelMemoryFiles()}>
                {memory.files.map((file) => (
                  <li key={file.path} data-bot-file={file.path}>
                    <Row
                      title={file.path}
                      tone="idle"
                      trailing={m.botsPanelFileSize({
                        kib: String(Math.max(1, Math.round(file.bytes / 1024))),
                      })}
                      selected={place.file === file.path}
                      tabIndex={(place.file ?? memory.files[0]?.path) === file.path ? 0 : -1}
                      onKeyDown={(event) =>
                        moveIn(rootRef.current, "[data-bot-file] button", event)
                      }
                      onClick={() => keep({ ...place, file: file.path })}
                    />
                  </li>
                ))}
              </ul>
              {memory.file ? (
                <article
                  className="fm-bot-file"
                  aria-label={memory.file.path}
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: a file that scrolls is a stop of its own, so the keyboard can scroll it
                  tabIndex={0}
                >
                  <pre>{memory.file.text}</pre>
                  {memory.file.cut && <p className="fm-bot-said">{m.botsPanelFileCut()}</p>}
                </article>
              ) : (
                <Empty>{m.botsPanelPickFile()}</Empty>
              )}
            </div>
          )}
        </section>
      )}

      {place.tab === "triggers" && (
        <section
          id="bot-pane-triggers"
          role="tabpanel"
          className="fm-bot-pane"
          data-bot-pane="triggers"
        >
          {bot.rules.length === 0 && <Empty>{m.botsPanelNoTriggers()}</Empty>}
          {[false, true].map((hooks) => {
            const group = bot.rules.filter((ref) => {
              const spec = byId.get(ref.id)?.spec;
              return (
                (spec?.kind === "event" &&
                  spec.integration === "infinitary" &&
                  spec.event === "webhook_call") === hooks
              );
            });
            if (!hooks && group.length === 0) return null;
            return (
              <div key={String(hooks)}>
                {hooks && <h3 className="fm-bot-heading">{m.botsPanelWebhooks()}</h3>}
                {group.length > 0 && (
                  <ul
                    className="fm-bot-list"
                    aria-label={hooks ? m.botsPanelWebhooks() : m.botsPanelTriggersLabel()}
                  >
                    {group.map((ref, index) => {
                      const rule = byId.get(ref.id);
                      const title = rule ? automationRuleTitle(rule) : ref.name;
                      const when = rule ? automationWhenWords(rule.spec, rule.when) : "";
                      return (
                        <li key={ref.id} data-bot-trigger={ref.id} className="fm-bot-trigger">
                          <Row
                            title={title}
                            tone={rule?.state === "enabled" ? "ok" : "idle"}
                            trailing={rule ? automationNextWords(rule) : undefined}
                            rest={when}
                            tabIndex={index === 0 ? 0 : -1}
                            ariaLabel={m.botsPanelTriggerLabel({ title, when })}
                            onKeyDown={(event) =>
                              moveIn(
                                event.currentTarget.closest("ul"),
                                "[data-bot-trigger] button:first-child",
                                event,
                              )
                            }
                            onClick={() =>
                              void point.openSettings("automation", ref.id).catch(() => false)
                            }
                          />
                          {hooks && (
                            <Button
                              size="sm"
                              variant="secondary"
                              data-webhook-link={ref.id}
                              onClick={() =>
                                void point
                                  .openSettings("automation", `webhook:${bot.id}:${ref.id}`)
                                  .catch(() => false)
                              }
                            >
                              {m.botsPanelWebhookCopy()}
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
          <Button
            size="sm"
            variant="secondary"
            data-webhook-add=""
            onClick={() =>
              void point.openSettings("automation", `webhook:${bot.id}`).catch(() => false)
            }
          >
            {m.botsPanelWebhookAdd()}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void point.openSettings("automation").catch(() => false)}
          >
            {m.botsPanelOpenAutomation()}
          </Button>
        </section>
      )}
    </div>
  );
}
