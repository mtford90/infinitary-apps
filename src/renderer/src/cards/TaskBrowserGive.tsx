import { CARD_REPLY_MAX_CHARS } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import type { BrowserGiveRecipient, TaskBrowserFact, TaskBrowserHandle } from "@shared/taskBrowser";
import { useEffect, useId, useRef, useState } from "react";
import { Button, Input } from "../design";

/** The recipient select's value for a new crewmate; an open task's is its id. */
const NEW = "";

const FIELD: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-1)",
  minWidth: 0,
};

/** A one-line control with its label before it, which keeps the panel short enough to show Give on a small card. */
const ROW: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "var(--space-2)",
  minWidth: 0,
  whiteSpace: "nowrap",
};

/**
 * Give to crewmate on a browser the captain opened (docs/task-browser.md,
 * "Giving a page to a crewmate"): their words for the crewmate, the
 * recipient, and what goes - the page itself while it is a plain visit and
 * the recipient is a new crewmate, otherwise a clean page at the address
 * they confirm here, while this page stays private. Give sends it bound to
 * the handle, site, document and way the panel opened on, never a later
 * page's, so a page that changed since is refused; Escape or Cancel sends
 * nothing.
 */
export function TaskBrowserGive({
  taskId,
  fact,
  handle,
  onClose,
  onSend,
  onGiven,
}: {
  taskId: string;
  fact: TaskBrowserFact & { state: "open" };
  handle: TaskBrowserHandle;
  onClose: () => void;
  /** The confirmation is on its way, or has answered without moving the page itself. */
  onSend: (sending: boolean) => void;
  /** The confirmation went through: `same` when the page itself went to this task's crewmate. */
  onGiven: (same: boolean) => void;
}) {
  const [words, setWords] = useState("");
  const [to, setTo] = useState(NEW);
  const [address, setAddress] = useState(fact.give?.clean ?? "");
  // What the captain read when the panel opened is what Give confirms.
  const [offer] = useState(() => ({
    handle,
    site: fact.site,
    same: fact.give?.same === true,
    visit: fact.give?.visit,
  }));
  const [recipients, setRecipients] = useState<BrowserGiveRecipient[]>([]);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const wordsRef = useRef<HTMLTextAreaElement>(null);
  const ids = useId();

  useEffect(() => {
    wordsRef.current?.focus();
    let live = true;
    void window.infinitary.browser
      .giveRecipients(taskId)
      .then((list) => {
        if (live) setRecipients(list);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [taskId]);

  // The page itself goes only from a plain visit, and only to a new crewmate on this task.
  const same = offer.same && to === NEW;
  const give = async () => {
    if (pending || words.trim() === "") return;
    setPending(true);
    setRefusal(null);
    onSend(true);
    let movedPage = false;
    try {
      const result = await window.infinitary.browser.give(taskId, {
        handle: offer.handle,
        site: offer.site,
        words: words.trim(),
        to: to === NEW ? { kind: "new" } : { kind: "task", task: to },
        ...(same ? { visit: offer.visit } : { clean: address.trim() }),
      });
      if (result.ok) {
        movedPage = same;
        onGiven(same);
      } else setRefusal(result.text);
    } catch {
      setRefusal(m.cardBrowserGiveFailed());
    } finally {
      setPending(false);
      if (!movedPage) onSend(false);
    }
  };

  return (
    <form
      data-browser-give={same ? "same" : "clean"}
      aria-label={m.cardBrowserGive()}
      onSubmit={(event) => {
        event.preventDefault();
        void give();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-2)",
        padding: "var(--space-3)",
        borderBottom: "1px solid var(--line-1)",
        background: "var(--bg-1)",
        fontSize: "var(--text-sm)",
        color: "var(--fg-1)",
        // On a short card the panel scrolls within the view rather than pushing the card's footer out.
        flexShrink: 1,
        minHeight: 0,
        overflowY: "auto",
      }}
    >
      <label htmlFor={`${ids}-words`} style={FIELD}>
        {m.cardBrowserGiveWords()}
        <textarea
          id={`${ids}-words`}
          ref={wordsRef}
          data-browser-give-words=""
          required
          rows={2}
          maxLength={CARD_REPLY_MAX_CHARS}
          value={words}
          onChange={(event) => setWords(event.target.value)}
          onKeyDown={(event) => {
            // Enter gives, as a one-line field would; Shift+Enter starts a new line.
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void give();
          }}
          style={{
            font: "inherit",
            color: "var(--fg-1)",
            background: "var(--surface-input)",
            border: "1px solid var(--line-1)",
            borderRadius: "var(--radius-m)",
            padding: "var(--space-2) var(--space-3)",
            resize: "vertical",
          }}
        />
      </label>
      <label htmlFor={`${ids}-to`} style={ROW}>
        {m.cardBrowserGiveTo()}
        <select
          id={`${ids}-to`}
          data-browser-give-to=""
          value={to}
          onChange={(event) => setTo(event.target.value)}
          // Drawn as the design's Input is, which has no select of its own.
          style={{
            fontFamily: "var(--font-ui)",
            fontSize: "var(--text-base)",
            color: "var(--fg-1)",
            background: "var(--surface-input)",
            border: "1px solid var(--line-1)",
            borderRadius: "var(--radius-m)",
            padding: "9px 14px",
            flex: 1,
            minWidth: 0,
          }}
        >
          <option value={NEW}>{m.cardBrowserGiveNew()}</option>
          {recipients.map((each) => (
            <option key={each.taskId} value={each.taskId}>
              {each.key ? `${each.key} · ${each.title}` : each.title}
            </option>
          ))}
        </select>
      </label>
      <p data-browser-give-what="" style={{ margin: 0, color: "var(--fg-2)" }}>
        {same
          ? m.cardBrowserGiveSame({ site: offer.site })
          : to === NEW
            ? m.cardBrowserGiveKept()
            : m.cardBrowserGiveKeptTask()}
      </p>
      {!same && (
        <label htmlFor={`${ids}-address`} style={ROW}>
          {m.cardBrowserGiveAddressLabel()}
          <Input
            id={`${ids}-address`}
            data-browser-give-address=""
            mono
            required
            style={{ flex: 1, minWidth: 0 }}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>
      )}
      {refusal && (
        <p role="alert" data-browser-give-refusal="" style={{ margin: 0, color: "var(--danger)" }}>
          {refusal}
        </p>
      )}
      <div style={{ display: "flex", gap: "var(--space-2)" }}>
        <Button
          variant="primary"
          size="sm"
          type="submit"
          pending={pending}
          disabled={words.trim() === "" || (!same && address.trim() === "")}
          data-browser-give-confirm=""
        >
          {m.cardBrowserGiveConfirm()}
        </Button>
        <Button variant="ghost" size="sm" type="button" onClick={onClose}>
          {m.dialogCancel()}
        </Button>
      </div>
    </form>
  );
}
