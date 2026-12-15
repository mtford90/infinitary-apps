import type { HostBrowserFrame, HostBrowserViewport } from "@core/host";
import type { ProtocolSend } from "./wheelScroll";

/** Wait for a compositor frame to stop changing before spending another encode. */
const REST_MS = 180;
/** One 2× version of the standard 1280 by 800 page, even at larger viewport sizes. */
const PIXEL_BUDGET = 4 * 1280 * 800;
/** Leave room for control traffic rather than emitting a large waiting still. */
const JPEG_BASE64_BUDGET = 512 * 1024;

/** A quiet-frame capture, independent of the engine's layout and evidence capture. */
export class BrowserRestFrame {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private revision = 0;
  private busy = false;
  private next: (() => void) | undefined;
  private lastMotion: string | undefined;
  private offerLast?: () => void;

  changed(): void {
    this.lastMotion = undefined;
    this.offerLast = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.next = undefined;
    this.revision++;
  }

  refresh(): void {
    const offer = this.offerLast;
    this.changed();
    offer?.();
  }

  offer(
    send: ProtocolSend,
    motion: HostBrowserFrame,
    want: () => number,
    show: (frame: HostBrowserFrame) => void,
  ): boolean {
    const { width, height, data } = motion;
    const wantsDetail = want() > 1;
    // Capturing a still itself triggers a compositor frame. If the pixels did not
    // change, it must neither erase the still nor schedule another capture.
    if (wantsDetail && this.lastMotion === data) return false;
    this.changed();
    this.offerLast = () => {
      this.offer(send, motion, want, show);
    };
    if (!wantsDetail) return true;
    this.lastMotion = data;
    const layout: HostBrowserViewport = { width, height };
    const revision = this.revision;
    const start = () => {
      const scale = Math.min(want(), 2, Math.sqrt(PIXEL_BUDGET / (layout.width * layout.height)));
      if (scale <= 1) return;
      if (this.busy) {
        this.next = start;
        return;
      }
      this.busy = true;
      const current = () => revision === this.revision && want() >= scale;
      void this.capture(send, layout, scale, current)
        .then((frame) => {
          if (frame && current()) show(frame);
        })
        .catch(() => undefined)
        .finally(() => {
          this.busy = false;
          const next = this.next;
          this.next = undefined;
          next?.();
        });
    };
    this.timer = setTimeout(() => {
      this.timer = undefined;
      start();
    }, REST_MS);
    return true;
  }

  private async capture(
    send: ProtocolSend,
    { width, height }: HostBrowserViewport,
    scale: number,
    current: () => boolean,
  ): Promise<HostBrowserFrame | undefined> {
    const { cssVisualViewport } = await send<{
      cssVisualViewport?: { pageX: number; pageY: number; scale: number };
    }>("Page.getLayoutMetrics");
    // A page zoomed by a gesture does not have a one-to-one CSS clip.
    if (!current() || !cssVisualViewport || cssVisualViewport.scale !== 1) return;
    const { pageX: x, pageY: y } = cssVisualViewport;
    const { data } = await send<{ data: string }>("Page.captureScreenshot", {
      format: "jpeg",
      quality: 88,
      clip: { x, y, width, height, scale },
      // Capturing the whole document changes the page's temporary layout and scrollbars.
      captureBeyondViewport: false,
    });
    if (data.length <= JPEG_BASE64_BUDGET) return { data, width, height, resting: true };
  }
}
