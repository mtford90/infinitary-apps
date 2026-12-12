import { pointedAtLines, sendNotesLabel } from "@shared/cardNotes";
import { CARD_REPLY_MAX_CHARS } from "@shared/cards";
import { COMPOSER_NOTICE_WORDS, limitBand } from "@shared/composer";
import * as m from "@shared/i18n/messages.generated";
import type { LastRound } from "@shared/lastTurn";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDictationField } from "../app/dictationField";
import { useCommandKeys } from "../app/keyHints";
import { useShellStore } from "../app/store";
import { GroupedPills, IconButton, KeyCap, MicroLabel } from "../design";
import { ComposerField } from "../design/core/ComposerField";
import { thisDesktop } from "../design/core/desktop";
import { DictationMark } from "../design/voice/VoiceInput";
import "./crewmate.css";
import { AnnotationPopover, NO_NOTES, QueuedNotes } from "./AnnotationControls";
import type { BrowserColumnTo } from "./browserRequest";
import { collapseIcon, openIcon } from "./CardThread";
import { FOLLOW_SLACK_PX } from "./CrewmateView";
import { firstmateQueue } from "./markedPictures";

/** Each target's words in the column's To (docs/task-browser.md, "To"). */
const TARGET_WORDS: Record<BrowserColumnTo, () => string> = {
  card: () => m.cardBrowserToCard(),
  crewmate: () => m.cardCrewmateSurface(),
  firstmate: () => m.cardBrowserToFirstmate(),
};

/**
 * The column's head beside a task's page (docs/task-browser.md, "To"; the
 * design skill's TaskBrowser): To, where the words written here go, as one
 * group of pills Tab reaches and the arrow keys move along, and the fold,
 * ⌘\. With one target there is nothing to pick and only the fold shows.
 */
export function BrowserColumnHead({
  taskId,
  targets,
  to,
  onTo,
  onFold,
}: {
  taskId: string;
  targets: readonly BrowserColumnTo[];
  to: BrowserColumnTo;
  onTo: (to: BrowserColumnTo) => void;
  onFold: (byKey: boolean) => void;
}) {
  const foldKeys = useCommandKeys("cards.thread");
  return (
    <div className="fm-browser-column-head" data-browser-column-head="">
      {targets.length > 1 && (
        <div className="fm-browser-to" data-browser-to={to}>
          {/* The pills name their group for a screen reader; this is its drawn label. */}
          <span aria-hidden="true">
            <MicroLabel>{m.cardBrowserTo()}</MicroLabel>
          </span>
          <GroupedPills<BrowserColumnTo>
            name={m.cardBrowserTo()}
            htmlName={`browser-to-${taskId}`}
            value={to}
            options={targets.map((target) => ({ value: target, label: TARGET_WORDS[target]() }))}
            onChange={onTo}
          />
        </div>
      )}
      <IconButton
        label={m.cardThreadCollapse()}
        {...foldKeys}
        size={28}
        data-thread-collapse=""
        onClick={(event) => onFold(event.detail === 0)}
        style={{ marginInlineStart: "auto" }}
      >
        {collapseIcon}
      </IconButton>
    </div>
  );
}

/** The newest words in a round, the first mate's reply first: the folded line's preview. */
function latestWords(turn: LastRound | null | undefined): string {
  if (!turn) return "";
  return turn.reply?.text || turn.words || turn.you;
}

/**
 * The first mate beside a task's page (docs/task-browser.md, "To"): the
 * conversation's latest lines, and a field whose words go the message box's
 * way with the task as the hint. A place the captain points at on the page
 * goes with them as its line - the page's address, what is under it and their
 * note - and no picture of the page ever does. Folded, it is its latest line
 * under the page.
 */
export function FirstmateLane({
  taskId,
  dock,
}: {
  taskId: string;
  dock: { folded: boolean; onToggle: (open: boolean, byKey: boolean) => void };
}) {
  const turn = useShellStore((s) => s.lastTurn);
  const busy = useShellStore((s) => s.firstmateBusy);
  const foldKeys = useCommandKeys("cards.thread");
  const log = useFollowedEnd(turn, busy);
  if (dock.folded) {
    const preview = latestWords(turn);
    return (
      <div className="fm-crew-browser-cue" data-browser-firstmate-folded="">
        <button
          type="button"
          data-thread-cue=""
          aria-keyshortcuts={foldKeys["aria-keyshortcuts"]}
          onClick={(event) => dock.onToggle(true, event.detail === 0)}
        >
          <span data-thread-cue-who="">{m.cardBrowserToFirstmate()}</span>
          <span data-thread-cue-said="" title={preview || undefined}>
            {preview}
          </span>
          {openIcon}
        </button>
      </div>
    );
  }
  const rounds = [turn?.previous, turn].filter(
    (round): round is LastRound => round !== null && round !== undefined,
  );
  return (
    <section
      data-browser-firstmate=""
      className="fm-crew-browser"
      aria-label={m.cardBrowserToFirstmate()}
    >
      <div
        ref={log.ref}
        className="fm-crew-log fm-browser-firstmate-log"
        role="log"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the lines scroll by keys.
        tabIndex={0}
        onScroll={log.onScroll}
      >
        <p className="fm-browser-firstmate-about">{m.cardBrowserFirstmateAbout()}</p>
        {rounds.map((round, index) => (
          <div
            // The two rounds the strip keeps: the older one first.
            key={index === rounds.length - 1 ? "newest" : "previous"}
            className="fm-browser-firstmate-round"
            data-browser-firstmate-round={index === rounds.length - 1 ? "newest" : "previous"}
          >
            {(round.words ?? round.you) && (
              <p data-browser-firstmate-you="">
                <span className="who">{m.planStepYou()}</span>
                {round.words ?? round.you}
              </p>
            )}
            {round.reply && (
              <p data-browser-firstmate-reply="">
                <span className="who">{m.cardBrowserToFirstmate()}</span>
                {round.reply.words ?? round.reply.text}
              </p>
            )}
          </div>
        ))}
        {busy && rounds.length > 0 && (
          <p className="fm-browser-firstmate-working" data-browser-firstmate-working="">
            {m.cardBrowserFirstmateWorking()}
          </p>
        )}
      </div>
      <FirstmateComposer taskId={taskId} />
    </section>
  );
}

/**
 * The lane's lines follow their end while the captain reads at the end, as
 * the Crewmate column's do: a new round, its reply or the field growing
 * keeps the newest line in sight.
 */
function useFollowedEnd(turn: LastRound | null | undefined, busy: boolean) {
  const ref = useRef<HTMLDivElement | null>(null);
  const atEnd = useRef(true);
  const onScroll = useCallback(() => {
    const node = ref.current;
    if (!node) return;
    atEnd.current = node.scrollHeight - node.scrollTop - node.clientHeight <= FOLLOW_SLACK_PX;
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new rounds and the working line are the triggers.
  useLayoutEffect(() => {
    const node = ref.current;
    if (node && atEnd.current) node.scrollTop = node.scrollHeight;
  }, [turn, busy]);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, onScroll };
}

/** The first mate's field beside the page, with the notes pointed at on it. */
function FirstmateComposer({ taskId }: { taskId: string }) {
  const queue = firstmateQueue(taskId);
  const draft = useShellStore((s) => s.replyDrafts[queue] ?? "");
  const sending = useShellStore((s) => Boolean(s.sendingReplies[queue]));
  const refusal = useShellStore((s) => s.replyErrors[queue]);
  const notes = useShellStore((s) => s.replyNotes[queue] ?? NO_NOTES);
  const writing = useShellStore((s) =>
    s.annotationPick?.cardId === queue ? s.annotationPick.note : undefined,
  );
  const [focus, setFocus] = useState(false);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const foot = useRef<HTMLDivElement | null>(null);
  const text = draft.trim();
  const change = (value: string) => useShellStore.getState().setReplyDraft(queue, value);
  const dictation = useDictationField(field, () => draft, change);
  const canSend =
    !sending && (text.length > 0 || notes.length > 0) && text.length <= CARD_REPLY_MAX_CHARS;
  const setRefusal = (why: string | null) =>
    useShellStore.setState((s) => {
      const { [queue]: _was, ...rest } = s.replyErrors;
      return { replyErrors: why === null ? rest : { ...rest, [queue]: why } };
    });
  const send = async () => {
    // Read now: a note queued by the key that sends is already in the queue.
    const held = useShellStore.getState();
    const queued = held.replyNotes[queue] ?? NO_NOTES;
    const words = (held.replyDrafts[queue] ?? "").trim();
    if (held.sendingReplies[queue] || (!words && queued.length === 0)) return;
    if (words.length > CARD_REPLY_MAX_CHARS) return;
    useShellStore.setState((s) => ({ sendingReplies: { ...s.sendingReplies, [queue]: true } }));
    setRefusal(null);
    try {
      // The marks leave as their lines alone: no picture of the page goes to the first mate.
      const message = [
        words,
        ...(queued.length ? ["", ...pointedAtLines(queued, { pictures: false })] : []),
      ]
        .join("\n")
        .trim();
      const held = await useShellStore.getState().sendToFirstmate(taskId, message);
      if (held) {
        setRefusal(COMPOSER_NOTICE_WORDS[held]);
        return;
      }
      change("");
      if (queued.length)
        useShellStore.setState((s) => ({
          replyNotes: {
            ...s.replyNotes,
            [queue]: (s.replyNotes[queue] ?? []).filter((note) => !queued.includes(note)),
          },
        }));
    } catch (caught) {
      setRefusal((caught instanceof Error && caught.message) || m.cardBrowserFirstmateNotSent());
    } finally {
      useShellStore.setState((s) => {
        const { [queue]: _sent, ...rest } = s.sendingReplies;
        return { sendingReplies: rest };
      });
    }
  };
  return (
    <div ref={foot} className="fm-crew-foot">
      <div className="fm-crew-notes" data-crew-notes={notes.length}>
        <QueuedNotes cardId={queue} />
      </div>
      {writing && <AnnotationPopover cardId={queue} send={() => void send()} />}
      <div className="fm-crew-box">
        <div
          className="fm-crew-compose"
          data-firstmate-composer=""
          data-focus={focus ? "" : undefined}
        >
          <span className="prompt" aria-hidden="true">
            {/* i18n-exempt: a symbol */}
            &gt;
          </span>
          <ComposerField
            fieldRef={field}
            aria-label={m.cardBrowserFirstmateField()}
            messageField="reply"
            placeholder={m.cardBrowserFirstmateField()}
            value={draft}
            // Held, not disabled, while the words send: a disabled field drops the focus.
            readOnly={sending}
            recording={dictation.recording}
            lineCap={6}
            frame={foot}
            canSend={canSend}
            onSend={() => void send()}
            onChange={(event) => change(event.target.value)}
            onKeyDown={(event) => {
              if (dictation.keyDown(event)) return;
              // Escape still hides the card; every other key is the field's own.
              if (event.key !== "Escape") event.stopPropagation();
            }}
            onFocus={() => setFocus(true)}
            onBlur={() => setFocus(false)}
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: "var(--text-sm)",
              lineHeight: "var(--leading-body)",
              opacity: dictation.recording ? 0.55 : 1,
              transition: "opacity var(--dur-med) var(--ease-out)",
            }}
          />
          <span className="to" data-firstmate-sends="">
            {notes.length > 0 ? sendNotesLabel(notes.length) : m.cardBrowserFirstmateSends()} ·{" "}
            <KeyCap>{thisDesktop().mac ? "↩" : "Enter"}</KeyCap>
          </span>
        </div>
      </div>
      <DictationMark
        recording={dictation.recording}
        transcribing={dictation.transcribing}
        onAbandon={() => {
          useShellStore.getState().abandonRecording();
          field.current?.focus();
        }}
        onAccept={() => useShellStore.getState().acceptRecording()}
      />
      {limitBand(text.length, CARD_REPLY_MAX_CHARS) === "over" && (
        <p className="fm-crew-limit" role="status">
          <span>{m.composerTooLongShorten()}</span>
        </p>
      )}
      {refusal && (
        <p className="fm-crew-refusal" role="alert" data-firstmate-refusal="">
          {refusal}
        </p>
      )}
    </div>
  );
}
