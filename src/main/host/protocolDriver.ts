import type { HostBrowserPage, HostBrowserViewport } from "@core/host";
import {
  endAsks,
  layOut,
  type ProtocolPage,
  pageSend,
  prepareProtocolPage,
  protocolCommands,
  protocolMessage,
  protocolState,
  restream,
} from "./pageProtocol";

/** A page's protocol commands, watches and pending asks, independent of which program owns it. */
export function protocolDriver(page: ProtocolPage, viewport: HostBrowserViewport) {
  const state = protocolState(page, viewport);
  const send = pageSend(page);
  let ended = false;
  const watchAgain = (): void => {
    if (!ended && page.alive() && state.watcher) void restream(send, state);
  };
  const watch: HostBrowserPage["watch"] = (onFrame, rest) => {
    if (ended || !page.alive()) return () => undefined;
    state.watcher = onFrame;
    state.rest = rest;
    void restream(send, state);
    return () => {
      if (state.watcher !== onFrame) return;
      state.watcher = undefined;
      state.rest = undefined;
      state.restFrame.changed();
      if (!ended && !state.capturing && page.alive()) {
        void send("Page.stopScreencast").catch(() => undefined);
      }
    };
  };
  return {
    send,
    commands: protocolCommands(page, state),
    watch,
    watchAgain,
    async resize(next: HostBrowserViewport, resizeHost: () => void | Promise<void>) {
      if (ended || !page.alive()) return;
      if (next.width === state.size.width && next.height === state.size.height) return;
      state.restFrame.changed();
      state.size = { width: next.width, height: next.height };
      await resizeHost();
      if (ended || !page.alive()) return;
      await layOut(send, state);
      if (!ended && page.alive()) await restream(send, state);
    },
    message(method: string, params: Record<string, unknown>, sessionId?: string) {
      if (ended || !page.alive()) return;
      if (method === "Target.attachedToTarget" || method === "Target.detachedFromTarget") {
        void state.frames.onEvent(method, params, sessionId).catch(() => undefined);
      } else {
        protocolMessage(page, state, method, params, sessionId);
      }
    },
    prepare: (admitPendingNavigation?: () => Promise<void>) =>
      prepareProtocolPage(page, state, admitPendingNavigation),
    end() {
      if (ended) return;
      ended = true;
      state.watcher = undefined;
      state.rest = undefined;
      state.restFrame.changed();
      endAsks(state);
    },
  };
}
