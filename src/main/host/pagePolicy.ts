import type { HostBrowserOpen } from "@core/host";
import type { WebContents } from "electron";

/**
 * A task page's preferences, what its browser asks its policy, and how its
 * navigations are guarded: shared by the task browser (./taskBrowser.ts)
 * and the window program's live pages (../livePages/registry.ts).
 */

/** A task page's preferences, a page the window program keeps live included (../livePages/registry.ts). */
export const PAGE_PREFERENCES = {
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  sandbox: true,
  webSecurity: true,
  webviewTag: false,
  backgroundThrottling: false,
  spellcheck: false,
  navigateOnDragDrop: false,
  safeDialogs: true,
} as const;

/** An address a page's navigation reaches over the network, where its request is judged. */
const WEB_NAVIGATION = /^https?:/i;

/**
 * The address of the document a request came from: a page's own requests to
 * a server on this computer its top-level move reached go through, and no
 * other's. The browser names the document that started a request (its
 * initiator, which no page sets and no referrer policy hides), and that
 * decides; a frame's recorded address can still read the page before a new
 * document, or nothing, while that document asks for its parts, so it
 * decides only a request the browser started with no initiator. An opaque
 * initiator ("null") names no page.
 */
function topPageOf(details: { initiatorOrigin?: string; frame?: Electron.WebFrameMain | null }): {
  page?: string;
} {
  if (details.initiatorOrigin !== undefined) {
    return details.initiatorOrigin && details.initiatorOrigin !== "null"
      ? { page: details.initiatorOrigin }
      : {};
  }
  try {
    const page = details.frame?.top?.url;
    return page ? { page } : {};
  } catch {
    // A frame that went away mid-request has no address to read.
    return {};
  }
}

/** A browser's policy, as the core holds it (`HostBrowserOpen.allow`). */
export type BrowserPolicy = HostBrowserOpen["allow"];

/** What a browser's policy is asked about one request. */
export function policyRequestOf(details: {
  url: string;
  resourceType: string;
  initiatorOrigin?: string;
  frame?: Electron.WebFrameMain | null;
}): Parameters<BrowserPolicy>[0] {
  return {
    url: details.url,
    topLevel: details.resourceType === "mainFrame",
    frame: details.resourceType === "subFrame",
    ...topPageOf(details),
  };
}

/**
 * The policy's answer, refusing when the policy throws: Chromium waits for
 * an answer to every request it hands `onBeforeRequest`, and a throw would
 * give it none.
 */
export function allows(allow: BrowserPolicy, request: Parameters<BrowserPolicy>[0]): boolean {
  try {
    return allow(request) === true;
  } catch {
    return false;
  }
}

/**
 * A web address the policy refuses is refused by its request
 * (`onBeforeRequest`), so the page shows the browser's own refusal at that
 * address, as Google Chrome's does, and never stays put as if nothing was
 * asked (docs/task-browser.md, "A page on a refused address"); any other
 * scheme never reaches the network, so its navigation, a frame's or a
 * redirect's is refused here.
 */
export function guardNavigations(contents: WebContents, allow: BrowserPolicy): void {
  const refuse = (event: { preventDefault: () => void }, url: string, topLevel: boolean): void => {
    if (WEB_NAVIGATION.test(url)) return;
    if (!allows(allow, { url, topLevel, frame: !topLevel })) event.preventDefault();
  };
  contents.on("will-navigate", (event) => refuse(event, event.url, true));
  contents.on("will-redirect", (event) => refuse(event, event.url, event.isMainFrame));
  // The page's own move fires both events; it is asked once, as `will-navigate`,
  // so the policy hears one page (docs/audit-stream.md).
  contents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame) refuse(event, event.url, false);
  });
}
