import type { KeySystem } from "@shared/platform";
import { TASK_BROWSER_PASTE_MAX, type TaskBrowserInput } from "@shared/taskBrowser";
import type React from "react";
import { useCallback, useEffect, useRef } from "react";
import { thisDesktop } from "../design/core/desktop";

/**
 * The page's own size for the picture each canvas draws, as the page was laid
 * out when it was taken. A press maps by it, never by the picture's pixels:
 * an engine may send a picture smaller than the page, as Chrome does with a
 * stream asked at an older size, and its pixels are then not the page's.
 */
export const pageSizes = new WeakMap<HTMLCanvasElement, { width: number; height: number }>();

/** Alt 1, Control 2, Meta 4, Shift 8: the browser protocol's own modifier bits. */
function modifiersOf(event: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): number {
  return (
    (event.altKey ? 1 : 0) |
    (event.ctrlKey ? 2 : 0) |
    (event.metaKey ? 4 : 0) |
    (event.shiftKey ? 8 : 0)
  );
}

/** The editing keys, sent to the page as its own editing commands. */
const EDITING_COMMANDS: Record<string, "selectAll" | "undo" | "cut" | "copy" | "paste"> = {
  a: "selectAll",
  z: "undo",
  x: "cut",
  c: "copy",
  v: "paste",
};

type EditingCommand = NonNullable<Extract<TaskBrowserInput, { kind: "key" }>["command"]>;

/**
 * The editing command a key stands for in the window's own key system
 * (docs/keyboard.md, "Keys on each system"): ⌘ on a Mac, Ctrl on Linux,
 * where Ctrl+Y redoes too. The page gets the command whatever system it
 * runs on.
 */
function editingCommand(event: React.KeyboardEvent, system: KeySystem): EditingCommand | undefined {
  const held = system === "mac" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!held || event.altKey) return undefined;
  const key = event.key.toLowerCase();
  if (key === "z" && event.shiftKey) return "redo";
  if (key === "y" && system !== "mac") return "redo";
  return EDITING_COMMANDS[key];
}

function typedText(event: React.KeyboardEvent): string | undefined {
  if (event.metaKey || event.ctrlKey) return undefined;
  if (event.key === "Enter") return "\r";
  return event.key.length === 1 ? event.key : undefined;
}

const MOUSE_BUTTONS = ["left", "middle", "right"] as const;

/**
 * The button a move holds down, from the pointer's held buttons: a move with
 * one held is a drag, which selects words and moves sliders on the page.
 */
function heldButton(buttons: number): Extract<TaskBrowserInput, { kind: "pointer" }>["button"] {
  if (buttons & 1) return "left";
  if (buttons & 2) return "right";
  if (buttons & 4) return "middle";
  return "none";
}

type KeyInput = Extract<TaskBrowserInput, { kind: "key" }>;

/** The editing keys as the page gets them when they came from the right-click menu rather than the key. */
const COPY_KEY: Omit<KeyInput, "type"> = {
  kind: "key",
  key: "c",
  code: "KeyC",
  keyCode: 67,
  modifiers: 4,
  command: "copy",
};
const SELECT_ALL_KEY: Omit<KeyInput, "type"> = {
  kind: "key",
  key: "a",
  code: "KeyA",
  keyCode: 65,
  modifiers: 4,
  command: "selectAll",
};

/** The paste key as the page gets it when the paste came from the menu rather than the key. */
const PASTE_KEY: Omit<KeyInput, "type"> = {
  kind: "key",
  key: "v",
  code: "KeyV",
  keyCode: 86,
  modifiers: 4,
  command: "paste",
};

/**
 * One input to the page, and what its answer asks of this window: the words
 * the page copied on its own computer, when that is not this one, go on this
 * computer's clipboard, and a right click the page left to the browser opens
 * the window's own Copy, Paste and Select all (docs/task-browser.md, "Copy").
 * Paste comes back as the window's own paste, which carries the words.
 */
async function sendInput(taskId: string, input: TaskBrowserInput): Promise<void> {
  const answer = await window.infinitary.browser.input(taskId, input).catch(() => null);
  if (!answer?.ok) return;
  if (answer.copied) await navigator.clipboard.writeText(answer.copied).catch(() => undefined);
  if (!answer.menu) return;
  const pick = await window.infinitary.app.browserMenu().catch(() => null);
  const key = pick === "copy" ? COPY_KEY : pick === "select-all" ? SELECT_ALL_KEY : null;
  if (!key) return;
  await sendInput(taskId, { ...key, type: "down" });
  await sendInput(taskId, { ...key, type: "up" });
}

/**
 * The captain's own input on the page while he has control: the pointer,
 * the wheel and the keys on the picture, at the page's own pixels, sent as
 * they came. Moves go at most once a frame. Nothing here keeps any of it.
 */
export function useCaptainInput(taskId: string, enabled: boolean) {
  const area = useRef<HTMLDivElement | null>(null);
  const pendingMove = useRef<TaskBrowserInput | null>(null);
  const frame = useRef(0);
  const keysDown = useRef(new Set<string>());
  /** The paste key pressed and its paste not yet come: the key, sent with the words once it does. */
  const pendingPaste = useRef<Omit<KeyInput, "type"> | null>(null);

  const send = useCallback(
    (input: TaskBrowserInput) => {
      void sendInput(taskId, input);
    },
    [taskId],
  );

  /**
   * A point on the picture, as the page's own pixels at the size the page
   * was laid out at when the picture drawn now was taken; null off the page,
   * unless `edge` holds it to the page's edge (a button let go off it).
   */
  const pointOf = useCallback((clientX: number, clientY: number, edge = false) => {
    const canvas = area.current?.querySelector("canvas");
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const { width, height } = pageSizes.get(canvas) ?? canvas;
    const x = ((clientX - rect.left) * width) / rect.width;
    const y = ((clientY - rect.top) * height) / rect.height;
    const off = x < 0 || y < 0 || x > width || y > height;
    if (off && !edge) return null;
    return {
      x: Math.min(width, Math.max(0, x)),
      y: Math.min(height, Math.max(0, y)),
    };
  }, []);

  useEffect(() => {
    const node = area.current;
    if (!enabled || !node) return;
    // The wheel scrolls the page, not the view: a listener that may say so.
    const onWheel = (event: WheelEvent) => {
      const point = pointOf(event.clientX, event.clientY);
      if (!point) return;
      event.preventDefault();
      send({
        kind: "wheel",
        ...point,
        deltaX: Math.max(-10_000, Math.min(10_000, event.deltaX)),
        deltaY: Math.max(-10_000, Math.min(10_000, event.deltaY)),
        modifiers: modifiersOf(event),
      });
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    // A paste on the view carries the words on this computer's own
    // clipboard, which the page's computer may not share; the window reads
    // them only from the paste the captain made (docs/task-browser.md, "Paste").
    const onPaste = (event: ClipboardEvent) => {
      const focused = document.activeElement;
      if (!focused || !node.contains(focused)) return;
      event.preventDefault();
      const text = event.clipboardData?.getData("text/plain") ?? "";
      const key = pendingPaste.current ?? PASTE_KEY;
      pendingPaste.current = null;
      send({
        ...key,
        type: "down",
        ...(text && text.length <= TASK_BROWSER_PASTE_MAX ? { clipboard: text } : {}),
      });
      send({ ...key, type: "up" });
    };
    document.addEventListener("paste", onPaste);
    return () => {
      node.removeEventListener("wheel", onWheel);
      document.removeEventListener("paste", onPaste);
      cancelAnimationFrame(frame.current);
      pendingMove.current = null;
      pendingPaste.current = null;
      keysDown.current.clear();
    };
  }, [enabled, pointOf, send]);

  const mouse = (type: "down" | "up" | "move") => (event: React.MouseEvent) => {
    if (!enabled) return;
    const point = pointOf(event.clientX, event.clientY, type === "up");
    if (!point) return;
    if (type === "down") area.current?.focus({ preventScroll: true });
    if (type !== "move") event.preventDefault();
    const input: TaskBrowserInput = {
      kind: "pointer",
      type,
      ...point,
      button: type === "move" ? heldButton(event.buttons) : (MOUSE_BUTTONS[event.button] ?? "left"),
      clickCount: type === "move" ? 0 : Math.min(3, Math.max(1, event.detail)),
      modifiers: modifiersOf(event),
    };
    if (type !== "move") {
      send(input);
      return;
    }
    const waiting = pendingMove.current !== null;
    pendingMove.current = input;
    if (waiting) return;
    frame.current = requestAnimationFrame(() => {
      const next = pendingMove.current;
      pendingMove.current = null;
      if (next) send(next);
    });
  };

  const key = (type: "down" | "up") => (event: React.KeyboardEvent) => {
    if (!enabled || event.nativeEvent.isComposing) return;
    const command = editingCommand(event, thisDesktop().keys);
    // The app's own ⌘ shortcuts stay the app's; every other key is the page's.
    if (event.metaKey && !command) return;
    const pressed: Omit<KeyInput, "type"> = {
      kind: "key",
      key: event.key.slice(0, 32),
      code: event.code.slice(0, 32),
      keyCode: Math.min(255, Math.max(0, event.keyCode)),
      modifiers: modifiersOf(event),
    };
    if (command === "paste") {
      event.stopPropagation();
      // The paste key goes on to the window's own paste, which carries the words.
      if (type === "down") {
        if (!event.repeat) pendingPaste.current = { ...pressed, command };
        return;
      }
      event.preventDefault();
      // No paste came: the page pastes from its own computer's clipboard.
      const key = pendingPaste.current;
      pendingPaste.current = null;
      if (key) {
        send({ ...key, type: "down" });
        send({ ...key, type: "up" });
      }
      return;
    }
    if (type === "up" && !keysDown.current.delete(event.code || event.key)) return;
    if (type === "down") keysDown.current.add(event.code || event.key);
    event.preventDefault();
    event.stopPropagation();
    const text = type === "down" ? typedText(event) : undefined;
    send({
      ...pressed,
      type,
      ...(text ? { text } : {}),
      ...(command && type === "down" ? { command } : {}),
    });
  };

  return {
    ref: area,
    handlers: enabled
      ? {
          tabIndex: 0,
          onMouseDown: mouse("down"),
          onMouseUp: mouse("up"),
          onMouseMove: mouse("move"),
          onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
          onKeyDown: key("down"),
          onKeyUp: key("up"),
        }
      : {},
  };
}
