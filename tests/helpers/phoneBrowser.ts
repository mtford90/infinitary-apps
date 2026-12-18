import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import type {
  HostBrowserInput,
  HostBrowserInputAnswer,
  HostBrowserOpen,
  HostLoadOutcome,
  HostTaskBrowser,
} from "@core/host";
import type { Core } from "@core/index";
import { seedTask } from "@core/tasks/seedTask";
import { encodePng } from "../e2e/pictureFixtures";
import { FakePage } from "./taskBrowserStandIn";

const TASK_ID = "phone-browser";
export const BROWSER_CARD_TITLE = "Check the harbour deck's Save button";
const DOOR_CARD_TITLE = "Try the harbour deck's Save button";
/** The made-up address the phone's own copy opens: only the test home's proxy answers it. */
export const DIRECT_SITE = "deck.harbour.test";
const DIRECT_PORT = 8473;
export const DIRECT_ORIGIN = `http://${DIRECT_SITE}:${DIRECT_PORT}`;
const DIRECT_TITLE = "Harbour deck";
const BOARD_TITLE = "Harbour board";

/**
 * The computer's page: one a crewmate's browser holds, as the desktop's host page does, painting the pictures a
 * watcher sees at the size it lays out at and keeping every input and size the phone sends, in order, with its fields.
 */
class PhonePage extends FakePage {
  inputs: HostBrowserInput[] = [];
  sizes: { width: number; height: number }[] = [];
  constructor(opened: HostBrowserOpen) {
    super(opened);
    this.nodeList = [];
  }
  override load = async (url: string): Promise<HostLoadOutcome> => {
    this.effects.push(`load ${url}`);
    this.current = url;
    this.pageTitle = url.startsWith(DIRECT_ORIGIN) ? DIRECT_TITLE : BOARD_TITLE;
    this.opened.onNavigated(url);
    return { ok: true };
  };
  override input = async (input: HostBrowserInput): Promise<HostBrowserInputAnswer> => {
    this.inputs.push(structuredClone(input));
    return {};
  };
  override resize = async (viewport: { width: number; height: number }) => {
    this.sizes.push({ ...viewport });
    this.size = { ...viewport };
  };
}

/** The host's task browsers for the phone test home: each page a PhonePage, kept so the journey can read it. */
export function phoneBrowserHost(): { host: HostTaskBrowser; pages: PhonePage[] } {
  const pages: PhonePage[] = [];
  return {
    pages,
    host: {
      open: async (input) => {
        const page = new PhonePage(input);
        pages.push(page);
        return page;
      },
    },
  };
}

/**
 * A picture of the harbour board at a page's size, as a real JPEG the phone decodes: a dark bar over a light page and
 * a blue Save button in its middle, so a tap the phone maps to the page lands in a place the journey names.
 */
function boardPicture(dir: string, width: number, height: number): string {
  const png = join(dir, `board-${width}x${height}.png`);
  const jpeg = join(dir, `board-${width}x${height}.jpg`);
  const button = { left: width * 0.3, right: width * 0.7, top: height * 0.4, bottom: height * 0.5 };
  writeFileSync(
    png,
    encodePng(width, height, (x, y) => {
      if (y < 56) return [24, 32, 48];
      if (x > button.left && x < button.right && y > button.top && y < button.bottom)
        return [37, 99, 235];
      return [244, 246, 250];
    }),
  );
  // The host's frames are JPEG, and the phone draws whatever it decodes, so the stand-in sends JPEG too.
  execFileSync("sips", ["-s", "format", "jpeg", png, "--out", jpeg], { stdio: "ignore" });
  return readFileSync(jpeg).toString("base64");
}

const DIRECT_PAGE = `<!doctype html>
<html><head><meta name="viewport" content="width=device-width"><title>${DIRECT_TITLE}</title>
<style>body{font:20px -apple-system,sans-serif;margin:24px}a,button{display:block;margin:20px 0;font-size:22px}</style>
</head><body>
<h1>${DIRECT_TITLE}</h1>
<p id="visit"></p>
<button id="save">Save</button>
<a id="notes" href="/notes.txt">Download the notes</a>
<a id="away" href="http://localhost:PORT/board">The board on the computer</a>
<script>
document.getElementById("visit").textContent = document.cookie.includes("visit=1") ? "Seen before" : "First visit";
document.cookie = "visit=1; max-age=3600; path=/";
</script>
</body></html>`;

/**
 * INFI-93's part 2, the browser part (ios/Infinitary/InfinitaryUITests/PhoneJourney+Browser.swift): one task whose
 * crewmate's browser this computer holds, a card that offers it, the page's pictures, and the made-up trusted site the
 * phone's own copy opens through the proxy below. Every request the copy makes, with the cookie it carried, is kept.
 */
export function phoneBrowserControls(
  core: Core,
  pages: PhonePage[],
  home: string,
  /** What the phone sent the home's dispatch: the talk writes and the card calls, as the home records them. */
  sent: {
    writes: readonly { channel: string; args: unknown[] }[];
    cardRequests: readonly { channel: string; args: unknown }[];
  },
) {
  const pictures = join(home, "browser-pictures");
  mkdirSync(pictures, { recursive: true });
  const direct: { path: string; cookie: string | null; agent: string }[] = [];
  let port = 0;
  const site = createServer((request: IncomingMessage, response) => {
    const path = request.url ?? "/";
    if ((request.headers.host ?? "").startsWith(DIRECT_SITE))
      direct.push({
        path,
        cookie: request.headers.cookie ?? null,
        agent: request.headers["user-agent"] ?? "",
      });
    if (path === "/notes.txt") {
      response.writeHead(200, {
        "content-type": "text/plain",
        "content-disposition": 'attachment; filename="notes.txt"',
      });
      response.end("Moor at berth 4.\n");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      path.startsWith("/deck")
        ? DIRECT_PAGE.replace("PORT", String(port))
        : `<!doctype html><title>${BOARD_TITLE}</title><h1>${BOARD_TITLE}</h1>`,
    );
  });
  // The phone's copy reaches the made-up site through this loopback proxy alone: a CONNECT to it is joined to the
  // site above, and one to anywhere else is refused, so nothing the copy asks for leaves this computer.
  const tunnels: { target: string }[] = [];
  site.on("connect", (request: IncomingMessage, client: Socket, head: Buffer) => {
    const target = request.url ?? "";
    tunnels.push({ target });
    if (target !== `${DIRECT_SITE}:${DIRECT_PORT}`) {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = connect(port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  const listening = new Promise<void>((resolve) =>
    site.listen(0, "127.0.0.1", () => {
      port = (site.address() as { port: number }).port;
      resolve();
    }),
  );
  const page = () => pages.at(-1);
  // The card's id as the core keeps it, which the fixture's emit answers.
  let cardId = "";
  const browsers = () => {
    const held = core.services.browsers;
    if (!held) throw new Error("The phone test home has no task browsers");
    return held;
  };
  const open = async (url: string) => {
    const answer = await browsers().forTask(TASK_ID).navigate({ url });
    if (answer.refused) throw new Error(`The task's browser did not open ${url}: ${answer.text}`);
  };
  // What the computer accepted, beside what the phone sent: the card's thread and the crewmate's steers, each picture
  // counted, so a request the core refused never reads as delivered.
  const accepted = async () => {
    const thread = cardId ? await core.dispatch("inf:cards:thread", [cardId]) : { messages: [] };
    return {
      thread: thread.messages
        .filter((message) => message.who === "captain")
        .map((message) => ({
          text: message.text,
          notes: message.notes?.length ?? 0,
          pictures: message.sent?.pictures.length ?? 0,
        })),
      steered: core.services.tasks
        .timeline(TASK_ID)
        .filter((event) => event.kind === "steered" && event.actor === "captain")
        .map((event) => ({
          text: event.text,
          pictures: (event.data as { pictures?: unknown[] } | null)?.pictures?.length ?? 0,
        })),
    };
  };
  const state = () => ({
    fact: browsers().fact(TASK_ID) ?? null,
    effects: page()?.effects ?? [],
    inputs: page()?.inputs ?? [],
    sizes: page()?.sizes ?? [],
    watched: page()?.watcher !== undefined,
    direct,
    tunnels,
    writes: sent.writes.filter((write) =>
      ["inf:task:steer", "inf:converse"].includes(write.channel),
    ),
    replies: sent.cardRequests.filter((call) => call.channel === "inf:cards:reply"),
  });
  return {
    async command(command: string, body: () => Promise<string>): Promise<unknown> {
      switch (command) {
        case "GET browser-proxy":
          await listening;
          return { proxy: `127.0.0.1:${port}` };
        // The task, its browser at the board this computer serves, and the crewmate's card that offers it.
        case "POST browser-fixture": {
          await listening;
          const task = seedTask(core.services.tasks, {
            id: TASK_ID,
            title: "Make the harbour deck's buttons easier to press",
            status: "idle",
            shape: { kind: "implement", deliverable: "change" },
            // A crewmate that has run takes the Crewmate target's line; one that never started refuses it.
            sessionFile: `${TASK_ID}.jsonl`,
          });
          browsers().privateSites.add(DIRECT_SITE);
          await open(`http://localhost:${port}/board`);
          const fact = browsers().fact(TASK_ID);
          if (fact?.state !== "open" || !fact.session || fact.generation === undefined)
            throw new Error("The task's browser did not open");
          const cards = core.services.supervisor.cards;
          cardId = cards.emitCrewmateCard(
            task.id,
            {
              id: "phone-browser-card",
              title: BROWSER_CARD_TITLE,
              body: "<p>The Save button on the deck is small on a phone. Have a look at it beside this card.</p>",
              actions: [],
              attachment: {
                kind: "browser",
                label: "Open browser",
                taskId: task.id,
                session: fact.session,
                generation: fact.generation,
              },
            },
            task.title,
            "Opus 5.5",
            "on Mac mini",
          );
          cards.closeOut({ kind: "crewmate", taskId: task.id }, "idle");
          cards.flushBroadcast();
          return {
            title: BROWSER_CARD_TITLE,
            taskId: task.id,
            board: `localhost:${port}`,
            directOrigin: DIRECT_ORIGIN,
            directTitle: DIRECT_TITLE,
          };
        }
        // A second card whose door opens in control (`browser_control`), at the browser as it is now.
        case "POST browser-door-card": {
          const fact = browsers().fact(TASK_ID);
          if (fact?.state !== "open" || !fact.session || fact.generation === undefined)
            throw new Error("The task's browser is not open for a door");
          const cards = core.services.supervisor.cards;
          cards.emitCrewmateCard(
            TASK_ID,
            {
              id: "phone-browser-door",
              title: DOOR_CARD_TITLE,
              body: "<p>Try the deck's Save button yourself.</p>",
              actions: [],
              attachment: {
                kind: "browser",
                label: "Try it",
                taskId: TASK_ID,
                session: fact.session,
                generation: fact.generation,
                control: true,
              },
            },
            "Make the harbour deck's buttons easier to press",
            "Opus 5.5",
            "on Mac mini",
          );
          cards.closeOut({ kind: "crewmate", taskId: TASK_ID }, "idle");
          cards.flushBroadcast();
          return { title: DOOR_CARD_TITLE, ...state() };
        }
        // The crewmate moves its browser: to the deck, which a phone that trusts its address opens itself.
        case "POST browser-deck":
          await open(`${DIRECT_ORIGIN}/deck`);
          return state();
        case "POST browser-board":
          await open(`http://localhost:${port}/board`);
          return state();
        // The page paints at the size it lays out at, as the computer's page does while someone watches.
        case "POST browser-paint": {
          const shown = page();
          if (!shown?.watcher) return { painted: false, ...state() };
          shown.paint(boardPicture(pictures, shown.size.width, shown.size.height));
          return { painted: true, size: shown.size, ...state() };
        }
        case "GET browser-state":
          return { ...state(), ...(await accepted()) };
        // The crewmate takes its sign-in request back, keeping its browser where it is.
        case "POST browser-withdraw": {
          const answer = await browsers().forTask(TASK_ID).close({ withdraw: true });
          if (answer.refused)
            throw new Error(`The crewmate could not withdraw its request: ${answer.text}`);
          return state();
        }
        // The captain takes the page on the computer, where a sign-in request stays up while it holds it.
        case "POST browser-take-on-computer": {
          const taken = await browsers().takeControl(TASK_ID);
          if (!taken.ok)
            throw new Error(`The computer could not take the task's browser: ${taken.text}`);
          return state();
        }
        // The crewmate asks for a sign-in on whichever site its page is on, as browser_handoff names it.
        case "POST browser-signin": {
          const ask = JSON.parse((await body()) || "{}") as { reason?: string };
          const asked = await browsers().requestHelp(TASK_ID, {
            site: browsers().fact(TASK_ID)?.site ?? "",
            reason: ask.reason ?? "Sign in to the page",
            after: "Read the page",
            signIn: true,
          });
          if (!asked.ok)
            throw new Error(`The crewmate's sign-in request was refused: ${asked.text}`);
          return state();
        }
        default:
          return undefined;
      }
    },
    close(): void {
      site.closeAllConnections();
      site.close();
    },
  };
}
