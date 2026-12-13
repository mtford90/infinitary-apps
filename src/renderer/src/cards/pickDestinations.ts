import { type CardNote, noteText, pointedAtLines } from "@shared/cardNotes";
import * as m from "@shared/i18n/messages.generated";
import { useShellStore } from "../app/store";
import { markedSend, markedSource } from "./markedPictures";

/**
 * Where a part of a page picked with Point at may go besides the queue beside the page
 * (docs/task-browser.md, "Picking an element"): the clipboard, as words, and the first mate's
 * message box, as words and the picture with its mark. Neither sends anything: the clipboard
 * is the captain's to paste, and the message box waits for the captain's send.
 */

/** The pick's words for a paste anywhere: what the host read of it and the captain's comment, without the mark's place. */
export function pickWords(note: CardNote): string {
  return noteText({ ...note, place: undefined });
}

export async function copyPick(note: CardNote): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(pickWords(note));
    return true;
  } catch {
    return false;
  }
}

/**
 * The pick in the first mate's message box: its words, naming the task whose page it is, as a
 * pasted text that names that task as the send's hint, and its marked picture beside them, as a
 * reply would carry it. All of it is staged and the box focused in one step, for the captain to
 * write the rest; where the box would refuse any of it nothing is staged, and the answer is why.
 */
export async function tellFirstMate(owner: string, note: CardNote): Promise<string | null> {
  const task = markedSource(owner, note)?.task;
  const { notes: sent, pictures } = await markedSend(owner, [note]);
  // i18n-exempt: served to a model
  const heading = task
    ? `The captain picked this on the page in task ${task}'s browser:`
    : "The captain picked this on a page in a task's browser:";
  return useShellStore.getState().attachPick({
    text: [heading, ...pointedAtLines(sent)].join("\n"),
    name: m.cardNotePickedPart(),
    ...(task ? { task } : {}),
    images: pictures.map((picture) => ({
      id: Math.random().toString(36).slice(2),
      preview: `data:${picture.mimeType};base64,${picture.data}`,
      mimeType: picture.mimeType,
      data: picture.data,
      ...(picture.name ? { name: picture.name } : {}),
    })),
  });
}
