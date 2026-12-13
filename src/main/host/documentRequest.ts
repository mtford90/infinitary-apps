import type { WebContents } from "electron";

/** The last document request and whether the page answers a sent form. */
const documentRequests = new WeakMap<WebContents, { method: string; formAnswer: boolean }>();

/**
 * Track from the session's request hook, before the document can commit.
 * A popup without an opener can commit before did-create-window gives it
 * to drivePage; installing these listeners there misses its first POST.
 */
export function noteDocumentRequest(contents: WebContents, method: string): void {
  const previous = documentRequests.get(contents);
  if (previous) {
    previous.method = method;
    return;
  }
  const state = { method, formAnswer: false };
  documentRequests.set(contents, state);
  contents.on("did-navigate", () => {
    // A redirect that changes POST to GET is an ordinary page again.
    state.formAnswer = state.method === "POST";
  });
  contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
    // A load replaced by another (-3) leaves the page where it was.
    if (isMainFrame && code !== -3) state.formAnswer = state.method === "POST";
  });
}
/** Reload must not resend a form, even if Chromium only has its error page. */
export function answersForm(contents: WebContents): boolean {
  const request = documentRequests.get(contents);
  return (
    request?.formAnswer === true || (request?.method === "POST" && contents.isLoadingMainFrame())
  );
}
