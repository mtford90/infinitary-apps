import type { LivePageNotice } from "@shared/livePageProgram";
import type { WebContents } from "electron";

/** Page state read in the native host; the background keeps views, refs and all user-facing notices. */
export function followPageNotices(
  contents: WebContents,
  tell: (notice: LivePageNotice) => void,
): () => void {
  let address = "";
  const navigated = (_event: Electron.Event, url: string): void => {
    address = url;
    tell({ kind: "navigated", url, title: contents.getTitle(), newDocument: true });
  };
  const moved = (_event: Electron.Event, url: string, isMainFrame: boolean): void => {
    if (!isMainFrame || url === address) return;
    address = url;
    tell({ kind: "navigated", url, title: contents.getTitle(), newDocument: false });
  };
  const titled = (_event: Electron.Event, title: string): void => tell({ kind: "title", title });
  const failed = (
    _event: Electron.Event,
    code: number,
    _description: string,
    url: string,
    isMainFrame: boolean,
  ): void => {
    if (isMainFrame && code !== -3) tell({ kind: "load-failed", url });
  };
  const finished = (): void => tell({ kind: "load-finished" });
  contents.on("did-navigate", navigated);
  contents.on("did-navigate-in-page", moved);
  contents.on("page-title-updated", titled);
  contents.on("did-fail-load", failed);
  contents.on("did-finish-load", finished);
  return () => {
    if (contents.isDestroyed()) return;
    contents.off("did-navigate", navigated);
    contents.off("did-navigate-in-page", moved);
    contents.off("page-title-updated", titled);
    contents.off("did-fail-load", failed);
    contents.off("did-finish-load", finished);
  };
}
