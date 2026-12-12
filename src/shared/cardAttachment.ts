import { z } from "zod";

/** The longest label an author may give a card's live attachment ("View booking"). */
export const LIVE_ATTACHMENT_LABEL_MAX = 32;

/** The longest path a card's page from its task's project may name (`./projectPage`). */
export const PROJECT_PAGE_PATH_MAX = 256;

/**
 * One live thing a card points at, which the host owns and draws as chrome
 * between the body and the buttons, labeled by the card's author
 * (docs/task-browser.md, "From a card"; design skill ResponseCard, "A live
 * attachment"). The first kind is a task's own browser: the task, the
 * run of this Mac's task browsers it was open in (`session`, a new one each
 * time the app starts) and which of that task's browsers it was in that run
 * (`generation`), so a click can tell the browser the card was emitted with
 * from a newer one. The host writes every field but the label from what it
 * holds at emit; the author only names the label. A click opens the view and
 * nothing else: it never answers the card, runs no effect, and the body's
 * script can neither see nor press it. `handoff` marks a card that asks the
 * captain to take the browser over (docs/task-browser.md, "Asking for
 * help"): its strip is drawn as attention while the request stands.
 * `control` marks a door its author asked to open with the captain in
 * control (`browser_control`), for a page it built for them to try or pick
 * in: the press opens the view and takes control, a stopped browser opening
 * again first. A view or phone without the change opens it to watch
 * (`card-browser-control.md`).
 *
 * The second kind is a page from the task's project (docs/task-browser.md,
 * "A page from the project"): the task and the path of an HTML file
 * relative to its project folder, from a browser button with
 * `browser_page`. A click opens it in the task's own browser with the
 * captain in control after the host checks it again inside that folder
 * (`inf:cards:open-page`); no browser need be open, and it works the same
 * once the task has closed.
 */
export const liveAttachmentSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("browser"),
    label: z.string().min(1).max(LIVE_ATTACHMENT_LABEL_MAX),
    taskId: z.string().min(1).max(64),
    session: z.string().min(1).max(64),
    generation: z.number().int().positive(),
    handoff: z.literal(true).optional(),
    control: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal("page"),
    label: z.string().min(1).max(LIVE_ATTACHMENT_LABEL_MAX),
    taskId: z.string().min(1).max(64),
    path: z.string().min(1).max(PROJECT_PAGE_PATH_MAX),
  }),
]);
export type LiveAttachment = z.infer<typeof liveAttachmentSchema>;
