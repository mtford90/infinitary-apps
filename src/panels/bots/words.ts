import type { PanelBot } from "@infinitary/contracts";
import * as m from "./messages.generated";

/** A bot's state in the StatusDot's language: at rest, at work, or waiting for the captain. */
export const BOT_STATUS_TONES = {
  idle: "idle",
  working: "busy",
  waiting: "captain",
} as const satisfies Record<PanelBot["status"], string>;

export function botStatusWords(status: PanelBot["status"]): string {
  switch (status) {
    case "idle":
      return m.botsPanelStatusIdle();
    case "working":
      return m.botsPanelStatusWorking();
    case "waiting":
      return m.botsPanelStatusWaiting();
  }
}

/** One page per bot on the stack: a second click on its row brings the same card forward. */
export function botCardId(id: string): string {
  return `bot:${id}`;
}
