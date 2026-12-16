import { z } from "zod";
import {
  browserImportAnswerSchema,
  browserImportPreviewAnswerSchema,
  browserImportPreviewRequestSchema,
  browserImportRequestSchema,
  browserImportSuggestionSchema,
  browserImportsViewSchema,
} from "../browserImports";
import {
  crewLiveSchema,
  crewPictureSchema,
  crewResultTextSchema,
  crewTranscriptReadSchema,
} from "../crewTranscript";
import { crewCountsSchema } from "../events";
import { feedLineSchema } from "../feed";
import { pageElementAnswerSchema, pageElementAskSchema } from "../pageElement";
import { panelReadSchema } from "../panelSignIns";
import {
  privateSiteChangeSchema,
  privateSiteSchema,
  privateSitesViewSchema,
} from "../privateSites";
import {
  browserGiveRecipientSchema,
  browserGiveResultSchema,
  browserGiveSchema,
  browserLaunchAddressSchema,
  browserLaunchedSignInSchema,
  browserLaunchResultSchema,
  browserLaunchSchema,
  savedSignInsViewSchema,
  TASK_BROWSER_ASK_ANSWERS,
  taskBrowserCommandResultSchema,
  taskBrowserDisplaySchema,
  taskBrowserFactSchema,
  taskBrowserHandleSchema,
  taskBrowserInputResultSchema,
  taskBrowserInputSchema,
  taskBrowserPlacesSchema,
  taskBrowserReturnSchema,
  taskBrowserSizeSchema,
} from "../taskBrowser";
import { taskBoardReadSchema, taskBoardSchema, taskDetailSchema, taskViewSchema } from "../tasks";
import { type ChannelDeclaration, okSchema } from "./common";

/** The feed, the crew's counts, the task board and records, and a task's browser. */
/**
 * How many keys one exact-key lookup carries (`inf:tasks:keys`): a bound on
 * the request's size, well above the keys a window draws at once; a window
 * with more sends several.
 */
export const TASK_KEYS_PER_READ = 500;

export const taskChannels = {
  // `{ panel: true }` reads it as a panel or a card is handed it, each
  // Claude sign-in email written as its account's name (`panel-read-names.md`).
  "inf:feed:recent": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([panelReadSchema.optional()]),
    response: z.array(feedLineSchema),
  },
  "inf:crew:counts": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([]),
    response: crewCountsSchema,
  },
  // The task protocol (task-system P3, design section 9): the board a
  // late-attaching client resyncs from (live pushes ride inf:tasks), one
  // record in full, and the project index. Reads, plus opening a filing,
  // which clears its new mark. The record's lifecycle toggles ride
  // `inf:task:run`; every other write to a task happens by talking to the
  // Firstmate.
  // `{ closed: false }` reads it without the closed rows, the first read a
  // view makes when it comes back (`boardWithoutClosed`).
  "inf:tasks:board": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([taskBoardReadSchema.optional()]),
    response: taskBoardSchema,
  },
  // The first mate's show-task (primitives/app-actions.md): the captain's
  // window opens the task's record, as a panel's point.openTask does, and
  // nothing is stored. It answers the task it named.
  "inf:tasks:show": {
    effect: "change",
    surface: "core",
    reach: "home",
    request: z.tuple([z.string().trim().min(1).max(64)]),
    response: z.object({ id: z.string(), key: z.string(), title: z.string() }),
  },
  // `{ panel: true }` reads the record as a panel or a card is handed it, as
  // `inf:feed:recent` does.
  "inf:tasks:detail": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64), panelReadSchema.optional()]),
    response: taskDetailSchema,
  },
  // The task card's Crewmate tab (docs/task-card-tabs.md, "The Crewmate
  // tab"): the crewmate's sessions read as a transcript, its running turn's
  // words that its session does not hold yet, and one call's whole result
  // or one picture it holds, read when the tab opens or shows it.
  // The second argument is the revision the reader holds, as long as its
  // sessions make it; when the transcript has not moved since, the answer
  // carries no lines (`crewmate-transcript-held.md`).
  "inf:tasks:crewmate": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64), z.string().optional()]),
    response: crewTranscriptReadSchema,
  },
  "inf:tasks:crewmate:live": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64)]),
    response: crewLiveSchema,
  },
  "inf:tasks:crewmate:result": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64), z.string().min(1).max(512)]),
    response: crewResultTextSchema.nullable(),
  },
  "inf:tasks:crewmate:picture": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64), z.string().min(1).max(512)]),
    response: crewPictureSchema.nullable(),
  },
  // Closed work the board no longer lists, found by typed text (FI3-579
  // piece 3): the Tasks filter's "earlier" group. Empty text finds nothing.
  "inf:tasks:search": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().max(200)]),
    response: z.array(taskViewSchema),
  },
  // The recorded tasks with exactly these keys, live or closed at any age
  // (INF-3896): the window looks up every task key it draws that the board
  // does not list in one request. A key that names no task is left out.
  "inf:tasks:keys": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([z.array(z.string().min(1).max(64)).min(1).max(TASK_KEYS_PER_READ)]),
    response: z.array(taskViewSchema),
  },
  // Opening a filing clears its new mark (quiet ledger). Not a verdict.
  "inf:tasks:opened": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64)]),
    response: z.object({ opened: z.boolean() }),
  },
  // The captain's view watches a task's browser (docs/task-browser.md, "The
  // view"): pictures of its page go to whoever asked - a window, or a
  // computer that controls the first mate over the connection - on
  // `inf:browser:frame`, until it unwatches, its window reloads or closes, or
  // its connection goes. False when there is no browser to watch.
  "inf:browser:watch": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64), taskBrowserDisplaySchema.optional()]),
    response: z.object({ watching: z.boolean() }),
  },
  "inf:browser:unwatch": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64)]),
    response: okSchema,
  },
  // The room the asker's maximized view gives the task's page, or none once
  // it is restored (docs/task-browser.md, "The view"): the page lays out at
  // it while that asker watches. Asked of a watch the asker holds.
  "inf:browser:size": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64), taskBrowserSizeSchema.nullable()]),
    response: okSchema,
  },
  // A window in a program of its own says when it comes to the front and
  // when it leaves it (docs/phone-push.md, "When the computer sends"): the
  // window opened beside a first mate a command started, or a view on
  // another Mac. The first mate keeps each connection's latest word until
  // that connection drops, and pushes no card to a phone while one says it
  // is in front.
  "inf:window:front": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([z.boolean()]),
    response: okSchema,
  },
  // A window in a program of its own says whether someone is at its
  // computer (docs/phone-push.md, "When the computer sends"), from its own
  // program's reading of the lock, the display, the screen saver, the
  // keyboard and mouse, and the captain acting on a phone. The first mate
  // keeps each connection's latest word until that connection drops, and
  // holds a card's push to a phone while one says someone is there.
  "inf:window:someone-here": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([z.boolean()]),
    response: okSchema,
  },
  // The captain's own input to a task's page while he has control
  // (docs/task-browser.md, "Taking control"): the pointer and keys of the
  // window he sits at, on whichever computer; the core refuses it unless he
  // holds the browser, and nothing records it.
  "inf:browser:input": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64), taskBrowserInputSchema]),
    response: taskBrowserInputResultSchema,
  },
  // What the outline of a task's page names on screen now, each by role, name and
  // box (docs/task-browser.md, "Pointing at a page"; `card-note-places.md`): read once
  // when the captain's Point at holds the page's picture, from any view. Names only.
  "inf:browser:places": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64)]),
    response: taskBrowserPlacesSchema,
  },
  // Point at's Part of the page on a task's page (docs/task-browser.md, "Picking an element";
  // `browser-element-pick.md`): the element under a point of the page, one a step away,
  // or a pick's whole read, from any view. Read-only; nothing is recorded.
  "inf:browser:element": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64), pageElementAskSchema]),
    response: pageElementAnswerSchema,
  },
  // A task's own browser, from the captain's view of it (docs/task-browser.md,
  // "The view"): Stop browser, and Open again on a stopped one, from any
  // view; refused in words when it cannot.
  "inf:browser:stop": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64)]),
    response: taskBrowserCommandResultSchema,
  },
  "inf:browser:reopen": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64)]),
    response: taskBrowserCommandResultSchema,
  },
  // The captain's Take control and Return control (docs/task-browser.md,
  // "Taking control"), naming the browser his view shows, from any view.
  "inf:browser:take": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64), taskBrowserHandleSchema]),
    response: taskBrowserCommandResultSchema,
  },
  // The captain's answer to what a task's page asks (docs/task-browser.md,
  // "A site's asks"), naming the browser and the ask the captain's view shows.
  "inf:browser:ask": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([
      z.string().min(1).max(64),
      taskBrowserHandleSchema,
      z.number().int().positive(),
      z.enum(TASK_BROWSER_ASK_ANSWERS),
    ]),
    response: taskBrowserCommandResultSchema,
  },
  "inf:browser:return": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([
      z.string().min(1).max(64),
      taskBrowserHandleSchema,
      taskBrowserReturnSchema.optional(),
    ]),
    response: taskBrowserCommandResultSchema,
  },
  // The captain's Open browser in this computer's own window, and that
  // window's answer to the first mate's asked launch (docs/task-browser.md,
  // "A browser you open"): a task of its own holds a browser the captain
  // drives from its first page. A paired view never asks.
  "inf:browser:launch": {
    effect: "change",
    surface: "core",
    reach: "home",
    request: z.tuple([browserLaunchSchema]),
    response: browserLaunchResultSchema,
  },
  // The first mate's asked launch: this computer's own window opens the
  // browser, or says why not, before the answer comes back.
  "inf:browser:launch-ask": {
    effect: "change",
    surface: "core",
    reach: "home",
    request: z.tuple([z.strictObject({ address: browserLaunchAddressSchema.optional() })]),
    response: z.strictObject({ text: z.string() }),
  },
  // A browser the captain opened, read only by this computer's window: what
  // `inf:tasks:detail` leaves out of every other reader.
  "inf:browser:launched": {
    effect: "read",
    surface: "core",
    reach: "home",
    request: z.tuple([z.string().min(1).max(64)]),
    response: taskBrowserFactSchema.nullable(),
  },
  // The captain's Use my sign-in or Keep my sign-in at the site a browser
  // they opened is on, as their view showed it (docs/task-browser.md, "A
  // browser you open").
  "inf:browser:launched-sign-in": {
    effect: "change",
    surface: "core",
    reach: "home",
    request: z.tuple([
      z.string().min(1).max(64),
      taskBrowserHandleSchema,
      browserLaunchedSignInSchema,
    ]),
    response: taskBrowserCommandResultSchema,
  },
  // The captain's Give to crewmate on a browser they opened, as their view
  // showed it, and the open tasks it may go to (docs/task-browser.md,
  // "Giving a page to a crewmate").
  "inf:browser:give": {
    effect: "change",
    surface: "core",
    reach: "home",
    request: z.tuple([z.string().min(1).max(64), browserGiveSchema]),
    response: browserGiveResultSchema,
  },
  "inf:browser:give-recipients": {
    effect: "read",
    surface: "core",
    reach: "home",
    request: z.tuple([z.string().min(1).max(64)]),
    response: z.array(browserGiveRecipientSchema),
  },
  // The website sign-ins saved on this Mac for task browsers, and the
  // captain's Remove in Settings (docs/task-browser.md, "Signed-in sites").
  // They are this Mac's own, so no paired device asks.
  "inf:browser:sign-ins": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([]),
    response: savedSignInsViewSchema,
  },
  "inf:browser:sign-ins:automatic": {
    effect: "change",
    surface: "core",
    reach: "views",
    // With a computer that runs work, that computer's own entry (`kept-sign-ins.md`).
    request: z.tuple([
      z.string().min(1).max(260),
      z.string().min(1),
      z.boolean(),
      z.string().min(1).max(64).optional(),
    ]),
    response: taskBrowserCommandResultSchema,
  },
  "inf:browser:sign-ins:remove": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(260), z.string().min(1).max(64).optional()]),
    response: taskBrowserCommandResultSchema,
  },
  "inf:browser:sign-ins:remove-all": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(64).optional()]),
    response: taskBrowserCommandResultSchema,
  },
  // The captain's private sites list for task browsers on every computer
  // (docs/task-browser.md, "Private sites"): kept at the home, so a
  // computer that only runs work never holds it.
  "inf:browser:private-sites": {
    effect: "read",
    surface: "core",
    reach: "views",
    request: z.tuple([]),
    response: privateSitesViewSchema,
  },
  "inf:browser:private-sites:add": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([z.string().min(1).max(2_048)]),
    response: privateSiteChangeSchema,
  },
  "inf:browser:private-sites:remove": {
    effect: "change",
    surface: "core",
    reach: "views",
    request: z.tuple([privateSiteSchema]),
    response: privateSiteChangeSchema,
  },
  // The bookmarks and history the captain imports from another browser's
  // export files (docs/task-browser.md, "Imported bookmarks and history"):
  // kept at the home and read only by this computer's window, which
  // suggests them in a browser's address field. A view never asks.
  "inf:browser:imports": {
    effect: "read",
    surface: "core",
    reach: "home",
    request: z.tuple([]),
    response: browserImportsViewSchema,
  },
  "inf:browser:imports:preview": {
    effect: "change",
    surface: "core",
    reach: "home",
    request: z.tuple([browserImportPreviewRequestSchema]),
    response: browserImportPreviewAnswerSchema,
  },
  "inf:browser:imports:cancel": {
    effect: "change",
    surface: "core",
    reach: "home",
    request: z.tuple([z.string().min(1).max(64)]),
    response: z.null(),
  },
  "inf:browser:imports:import": {
    effect: "change",
    surface: "core",
    reach: "home",
    request: z.tuple([browserImportRequestSchema]),
    response: browserImportAnswerSchema,
  },
  "inf:browser:imports:remove": {
    effect: "change",
    surface: "core",
    reach: "home",
    request: z.tuple([z.string().min(1).max(64)]),
    response: browserImportsViewSchema,
  },
  "inf:browser:imports:remove-all": {
    effect: "change",
    surface: "core",
    reach: "home",
    request: z.tuple([]),
    response: browserImportsViewSchema,
  },
  "inf:browser:imports:suggest": {
    effect: "read",
    surface: "core",
    reach: "home",
    request: z.tuple([z.string().max(2_048)]),
    response: z.array(browserImportSuggestionSchema),
  },
} as const satisfies Record<string, ChannelDeclaration>;
