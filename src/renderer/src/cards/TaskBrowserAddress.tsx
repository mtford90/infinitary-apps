import type { BrowserImportSuggestion } from "@shared/browserImports";
import * as m from "@shared/i18n/messages.generated";
import type React from "react";
import { useEffect, useId, useRef, useState } from "react";
import type { LaunchPending } from "../app/browserLaunch";
import { useRestLabelWith } from "../design/core/restLabel";

/**
 * The address in the task browser's row (docs/task-browser.md, "Typing an
 * address"; the design skill's TaskBrowser page): the page's host in mono,
 * the rest of its address quieter, then what the crewmate just did. One
 * field holds them: while the captain holds the page they type or paste an
 * address there and Enter opens it; while they watch it is read-only, and a
 * click selects the whole address for copying.
 *
 * The field is one input over the drawn address. At rest its own text is
 * clear and the drawing shows; focused, the drawing hides and the input
 * shows the whole address, selected, so typing or pasting replaces it. What
 * they type stays in the field until Enter sends it once, and nothing here
 * keeps it. In this computer's own window, the bookmarks and history the
 * captain imported (docs/task-browser.md, "Imported bookmarks and history")
 * list under the field as they type: the arrow keys move through them, Enter
 * opens the one marked as if it were typed, and Escape closes the list
 * before it hands the keys back.
 */

type SuggestionList = { typed: string; rows: BrowserImportSuggestion[]; marked: number };
const NO_LIST: SuggestionList = { typed: "", rows: [], marked: -1 };

/** How long typing rests before the field asks for suggestions, in milliseconds. */
const SUGGEST_AFTER = 120;

const MONO: React.CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontSize: "var(--text-xs)",
  whiteSpace: "nowrap",
};

const CUT: React.CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 };

/**
 * Why an address the captain typed did not open, for the line under the row,
 * with what they typed, since that load's failed https form may land after
 * the answer; and, when https did not answer at a public site, the same
 * address again for Open over http (docs/task-browser.md, "Open over http").
 */
export type AddressRefusal = { text: string; typed?: string; http?: string };

/** The address after its host: path, query and fragment, as the field draws them at rest. */
export function addressRest(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    const rest = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return rest === "/" ? "" : rest;
  } catch {
    return "";
  }
}

export function TaskBrowserAddress({
  taskId,
  viewScope,
  url,
  site,
  notSecure,
  did,
  typable,
  readOnlyWhy,
  page,
  onRefusal,
  pending,
  onPendingDone,
  suggest,
}: {
  taskId: string;
  viewScope?: string;
  url: string;
  site: string;
  /** The page is a website over plain http: the field says Not secure before its host. */
  notSecure?: boolean;
  /** What the crewmate just did, or why it paused for the captain's help. */
  did?: string | undefined;
  /** The captain holds the page and changes are on: what they type opens. */
  typable: boolean;
  /** Why the field takes no typing, as Back's label says why it is off. */
  readOnlyWhy?: string | undefined;
  /** The page that takes the captain's keys back after Enter or Escape. */
  page: () => HTMLElement | null;
  /** The line under the row: why an address did not open, or null to clear it. */
  onRefusal: (refusal: AddressRefusal | null) => void;
  /**
   * On a browser the captain just opened (docs/task-browser.md, "A browser
   * you open"): focus the field, or open the first mate's address as if it
   * were typed, once the field takes typing; `onPendingDone` says it was done.
   */
  pending?: LaunchPending | undefined;
  onPendingDone?: () => void;
  /**
   * The captain's imported entries that answer what they typed, given only
   * in this computer's own window: a paired view or phone passes none.
   */
  suggest?: ((typed: string) => Promise<BrowserImportSuggestion[]>) | undefined;
}) {
  /** What the field holds while it has focus; null at rest, when it draws the page's address. */
  const [draft, setDraft] = useState<string | null>(null);
  /** Each Enter's turn; only the newest one's answer moves focus or shows its line. */
  const sent = useRef(0);
  const [sending, setSending] = useState(false);
  /** A click that focused the field selects the whole address, not a caret where it landed. */
  const freshFocus = useRef(false);
  const field = useRef<HTMLInputElement | null>(null);
  const editing = draft !== null;
  const rest = addressRest(url);
  const listId = useId();
  const typing = draft !== null && draft !== url ? draft.trim() : "";
  /**
   * The suggestions and the one the arrow keys marked (-1 for what the
   * captain typed), for the typing they answer. Any other typing lists none
   * in the same render, so Enter or a press never opens a row an edit made stale.
   */
  const [answer, setAnswer] = useState<SuggestionList>(NO_LIST);
  const { rows: suggestions, marked } = answer.typed === typing ? answer : NO_LIST;
  const setMarked = (to: (now: number) => number) =>
    setAnswer((now) => (now.typed === typing ? { ...now, marked: to(now.marked) } : now));
  /** Each ask's turn, so an answer for older typing never lists over newer. */
  const asked = useRef(0);
  const listed = suggestions.length > 0 && editing && typable;
  const closeList = () => {
    asked.current += 1;
    setAnswer(NO_LIST);
  };
  useEffect(() => {
    const turn = ++asked.current;
    if (!suggest || !typable || typing === "") return;
    const timer = setTimeout(() => {
      void suggest(typing)
        .catch(() => [])
        .then((found) => {
          if (turn !== asked.current) return;
          setAnswer({ typed: typing, rows: found, marked: -1 });
        });
    }, SUGGEST_AFTER);
    return () => clearTimeout(timer);
  }, [suggest, typable, typing]);

  const handBack = () => {
    closeList();
    setDraft(null);
    page()?.focus();
  };
  const open = async (typed: string, scope: string | undefined) => {
    const turn = ++sent.current;
    setSending(true);
    onRefusal(null);
    let refusal: AddressRefusal | null = null;
    try {
      const answer = await window.infinitary.browser.input(taskId, {
        kind: "open",
        url: typed,
        viewScope: scope,
      });
      if (!answer.ok)
        refusal = { text: answer.text, typed, ...(answer.http ? { http: typed } : {}) };
    } catch (caught) {
      refusal = {
        text: (caught instanceof Error && caught.message) || m.cardBrowserAddressFailed(),
        typed,
      };
    }
    if (turn !== sent.current) return;
    setSending(false);
    if (refusal !== null) onRefusal(refusal);
    // A slow page may end its load after the captain moved on, to another place or to a new
    // address not yet sent: the keys and that edit stay where they are.
    else if (document.activeElement === field.current && field.current?.value.trim() === typed)
      handBack();
  };
  const opening = useRef(open);
  opening.current = open;
  useEffect(() => {
    if (!typable || !pending) return;
    onPendingDone?.();
    // The one-shot launch names this private browser, not a painted frame. Its initial resize
    // may supersede the frame before the address reaches the host.
    if ("open" in pending) void opening.current(pending.open, undefined);
    else field.current?.focus();
  }, [typable, pending, onPendingDone]);
  const label = useRestLabelWith(
    readOnlyWhy ? `${m.cardBrowserAddress()} · ${readOnlyWhy}` : undefined,
    {},
    {
      ref: field,
      onFocus: (event) => {
        freshFocus.current = true;
        setDraft(url);
        event.currentTarget.select();
      },
      onBlur: () => {
        closeList();
        setDraft(null);
      },
      onKeyDown: (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          // An open list closes first; the next Escape brings the page's own address back.
          if (listed) closeList();
          else handBack();
          return;
        }
        if (listed && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : -1;
          setMarked((now) => {
            const next = now + step;
            return next < -1 ? suggestions.length - 1 : next >= suggestions.length ? -1 : next;
          });
          return;
        }
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        const chosen = listed && marked >= 0 ? suggestions[marked]?.url : undefined;
        const typed = chosen ?? (draft ?? "").trim();
        if (!typable || !typed) return;
        if (chosen) setDraft(chosen);
        closeList();
        void open(typed, viewScope);
      },
    },
  );

  return (
    <div
      data-browser-address=""
      data-browser-address-state={typable ? "yours" : "read-only"}
      style={{
        position: "relative",
        flex: "1 1 auto",
        minWidth: 0,
        alignSelf: "stretch",
        display: "flex",
        alignItems: "center",
      }}
    >
      <span
        aria-hidden="true"
        style={{
          display: "flex",
          alignItems: "baseline",
          gap: "var(--space-2)",
          flex: "1 1 auto",
          minWidth: 0,
          paddingInline: "var(--space-1)",
          visibility: editing ? "hidden" : undefined,
        }}
      >
        {notSecure && (
          <span
            data-browser-not-secure=""
            style={{
              fontSize: "var(--text-xs)",
              color: "var(--warn)",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {m.cardBrowserNotSecure()}
          </span>
        )}
        <span style={{ display: "flex", minWidth: 0, flexShrink: 1 }}>
          {/* The host never gives way; the rest of the address does. */}
          <span data-browser-site="" style={{ ...MONO, color: "var(--fg-1)", flexShrink: 0 }}>
            {site}
          </span>
          {rest && <span style={{ ...MONO, ...CUT, color: "var(--fg-3)" }}>{rest}</span>}
        </span>
        {did && (
          <span
            data-browser-did=""
            style={{
              ...CUT,
              whiteSpace: "nowrap",
              fontSize: "var(--text-sm)",
              color: "var(--fg-3)",
              flex: "1 1 0",
              flexShrink: 1000,
            }}
          >
            · {did}
          </span>
        )}
      </span>
      <input
        {...label}
        type="text"
        {...(suggest && typable
          ? {
              // A textbox may list suggestions (aria-autocomplete), so the field keeps
              // the role screen readers already know it by.
              "aria-autocomplete": "list" as const,
              ...(listed ? { "aria-controls": listId } : {}),
              ...(listed && marked >= 0 ? { "aria-activedescendant": `${listId}-${marked}` } : {}),
            }
          : {})}
        aria-label={m.cardBrowserAddress()}
        aria-description={
          [notSecure ? m.cardBrowserNotSecure() : undefined, did, readOnlyWhy]
            .filter(Boolean)
            .join(". ") || undefined
        }
        aria-busy={sending || undefined}
        readOnly={!typable}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        value={draft ?? url}
        onChange={(event) => {
          if (typable) setDraft(event.target.value);
        }}
        onMouseUp={(event) => {
          if (!freshFocus.current) return;
          freshFocus.current = false;
          event.preventDefault();
          event.currentTarget.select();
        }}
        onKeyUp={() => {
          freshFocus.current = false;
        }}
        style={{
          ...MONO,
          position: "absolute",
          inset: 0,
          width: "100%",
          margin: 0,
          // The same inset as the drawing, so the address stays put when focus comes.
          padding: "0 var(--space-1)",
          border: 0,
          borderRadius: "var(--radius-s)",
          outline: "none",
          background: "transparent",
          // At rest the drawing shows the address; focused, the field does.
          color: editing ? "var(--fg-1)" : "transparent",
          caretColor: editing && typable ? "var(--fg-1)" : "transparent",
          cursor: typable ? "text" : "default",
        }}
      />
      {listed && (
        <div
          id={listId}
          role="listbox"
          aria-label={m.cardBrowserSuggestions()}
          data-browser-suggestions=""
          style={{
            position: "absolute",
            top: "calc(100% + var(--space-1))",
            insetInlineStart: 0,
            insetInlineEnd: 0,
            zIndex: 5,
            padding: "var(--space-1) 0",
            background: "var(--bg-2)",
            border: "1px solid var(--line-2)",
            borderRadius: "var(--radius-m)",
            boxShadow: "var(--shadow-2)",
          }}
        >
          {suggestions.map((one, index) => (
            <div
              key={one.url}
              id={`${listId}-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === marked}
              data-browser-suggestion={one.url}
              // The field keeps focus: a press picks the entry as Enter does.
              onMouseDown={(event) => {
                event.preventDefault();
                setDraft(one.url);
                closeList();
                void open(one.url, viewScope);
              }}
              onMouseEnter={() => setMarked(() => index)}
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: "var(--space-2)",
                padding: "6px var(--space-3)",
                cursor: "pointer",
                minWidth: 0,
                background: index === marked ? "var(--bg-3)" : undefined,
              }}
            >
              {one.title && (
                <span
                  style={{
                    ...CUT,
                    whiteSpace: "nowrap",
                    fontSize: "var(--text-sm)",
                    color: "var(--fg-1)",
                    flexShrink: 0,
                    maxWidth: "45%",
                  }}
                >
                  {one.title}
                </span>
              )}
              <span style={{ ...MONO, ...CUT, color: "var(--fg-3)", flex: "1 1 auto" }}>
                {one.url}
              </span>
              <span style={{ fontSize: "var(--text-xs)", color: "var(--fg-3)", flexShrink: 0 }}>
                {one.kind === "bookmarks"
                  ? m.cardBrowserSuggestionBookmark()
                  : m.cardBrowserSuggestionHistory()}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
