import type { KeySystem } from "@shared/platform";
import { TASK_BROWSER_PASTE_MAX, type TaskBrowserInput } from "@shared/taskBrowser";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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

type Gesture = Extract<TaskBrowserInput, { kind: "pointer" | "wheel" | "key" }>;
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
async function sendInput(taskId: string, input: Gesture, current = () => true): Promise<void> {
  const scope = input.viewScope;
  const receipt = scope ? crypto.randomUUID() : undefined;
  const answer = await window.infinitary.browser
    .input(taskId, receipt ? { ...input, receipt } : input)
    .catch(() => null);
  if (!answer?.ok || !current()) return;
  if (answer.effects && scope && receipt) {
    void window.infinitary.browser
      .input(taskId, { kind: "effects", viewScope: scope, receipt })
      .then((effects) =>
        effects.ok && current() ? applyReply(taskId, input, effects, current) : undefined,
      )
      .catch(() => undefined);
  } else {
    void applyReply(taskId, input, answer, current).catch(() => undefined);
  }
}

async function applyReply(
  taskId: string,
  input: Gesture,
  answer: { copied?: string; menu?: true },
  current: () => boolean,
): Promise<void> {
  if (answer.copied) await navigator.clipboard.writeText(answer.copied).catch(() => undefined);
  if (!answer.menu) return;
  const pick = await window.infinitary.app.browserMenu().catch(() => null);
  const key = pick === "copy" ? COPY_KEY : pick === "select-all" ? SELECT_ALL_KEY : null;
  if (!key || !current()) return;
  const { viewScope } = input;
  await sendInput(taskId, { ...key, type: "down", viewScope }, current);
  await sendInput(taskId, { ...key, type: "up", viewScope }, current);
}

const IN_FLIGHT = 8;
const WAITING_INPUTS = 32;

type InputLane = {
  flying: number;
  waiting: Gesture[];
  clipboard: boolean;
  viewScope: string | undefined;
  closed?: true;
  generation?: number;
};

function joinContinuous(previous: Gesture, next: Gesture): Gesture | undefined {
  if (
    previous.kind === "pointer" &&
    next.kind === "pointer" &&
    previous.type === "move" &&
    next.type === "move" &&
    previous.button === next.button &&
    previous.modifiers === next.modifiers
  )
    return next;
  if (
    previous.kind !== "wheel" ||
    next.kind !== "wheel" ||
    previous.x !== next.x ||
    previous.y !== next.y ||
    previous.modifiers !== next.modifiers
  )
    return;
  if (
    Math.sign(previous.deltaX) !== Math.sign(next.deltaX) ||
    Math.sign(previous.deltaY) !== Math.sign(next.deltaY)
  )
    return;
  const deltaX = previous.deltaX + next.deltaX;
  const deltaY = previous.deltaY + next.deltaY;
  if (Math.abs(deltaX) <= 10_000 && Math.abs(deltaY) <= 10_000) return { ...next, deltaX, deltaY };
}

/**
 * The captain's own input on the page while he has control: the pointer,
 * the wheel and the keys on the picture, at the page's own pixels, sent as
 * they came. Moves go at most once a frame. Nothing here keeps any of it.
 */
export function useCaptainInput(
  taskId: string,
  enabled: boolean,
  pageKey: string,
  viewScope: string | undefined,
  marking: boolean,
) {
  const area = useRef<HTMLDivElement | null>(null);
  const receiving = useRef(enabled);
  useLayoutEffect(() => {
    receiving.current = enabled;
  }, [enabled]);
  const pendingMove = useRef<Gesture | null>(null);
  const frame = useRef(0);
  const keysDown = useRef(new Set<string>());
  const buttonsDown = useRef(new Set<number>());
  /** The paste key pressed and its paste not yet come: the key, sent with the words once it does. */
  const pendingPaste = useRef<Omit<KeyInput, "type"> | null>(null);
  const [overloaded, setOverloaded] = useState(false);
  const lane = useRef<InputLane>({
    flying: 0,
    waiting: [],
    clipboard: false,
    viewScope: undefined,
  });
  const lastPage = useRef(pageKey);
  useLayoutEffect(() => {
    if (lastPage.current === pageKey) return;
    lastPage.current = pageKey;
    setOverloaded(false);
  }, [pageKey]);
  useLayoutEffect(() => {
    if (!taskId || !pageKey) return;
    const current: InputLane = { flying: 0, waiting: [], clipboard: false, viewScope };
    lane.current = current;
    return () => {
      current.closed = true;
      current.waiting.length = 0;
      cancelAnimationFrame(frame.current);
      pendingMove.current = null;
      pendingPaste.current = null;
      keysDown.current.clear();
      buttonsDown.current.clear();
    };
  }, [taskId, pageKey, viewScope]);
  useLayoutEffect(() => {
    const current = lane.current;
    if (!marking) return;
    current.generation = (current.generation ?? 0) + 1;
    if (current.waiting.some((event) => event.kind !== "pointer" || event.type !== "move"))
      setOverloaded(true);
    current.waiting.length = 0;
    cancelAnimationFrame(frame.current);
    pendingMove.current = null;
    pendingPaste.current = null;
    keysDown.current.clear();
    if (current.viewScope) {
      void window.infinitary.browser
        .input(taskId, { kind: "cancel-pointer", viewScope: current.viewScope })
        .catch(() => undefined);
    }
    buttonsDown.current.clear();
  }, [marking, taskId]);

  const send = useCallback(
    (...inputs: Gesture[]): boolean => {
      const current = lane.current;
      if (current.closed || !receiving.current) return false;
      const issue = () => {
        while (current.flying < IN_FLIGHT) {
          const input = current.waiting.shift();
          if (!input) break;
          current.flying++;
          const clipboard = input.kind === "key" && !!input.clipboard;
          const scoped = { ...input, viewScope: current.viewScope };
          const generation = current.generation;
          void sendInput(taskId, scoped, () => !current.closed && generation === current.generation)
            .catch(() => undefined)
            .finally(() => {
              current.flying--;
              if (clipboard) current.clipboard = false;
              issue();
            });
        }
      };
      const [input] = inputs;
      if (!input) return false;
      const previous = current.waiting.at(-1);
      if (inputs.length === 1 && previous) {
        const joined = joinContinuous(previous, input);
        if (joined) {
          current.waiting[current.waiting.length - 1] = joined;
          return true;
        }
      }
      const clipboard = input.kind === "key" && !!input.clipboard;
      const release =
        inputs.length === 1 &&
        (input.kind === "pointer" || input.kind === "key") &&
        input.type === "up";
      // A press accepted below reserves room for its eventual release.
      const held = keysDown.current.size + buttonsDown.current.size;
      if (
        (clipboard && current.clipboard) ||
        (!release && current.waiting.length + inputs.length + held >= WAITING_INPUTS)
      ) {
        setOverloaded(true);
        return false;
      }
      if (clipboard) current.clipboard = true;
      current.waiting.push(...inputs);
      issue();
      return true;
    },
    [taskId],
  );

  const flushMove = useCallback(() => {
    cancelAnimationFrame(frame.current);
    const next = pendingMove.current;
    pendingMove.current = null;
    if (next) send(next);
  }, [send]);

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
      flushMove();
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
      flushMove();
      send(
        {
          ...key,
          type: "down",
          ...(text && text.length <= TASK_BROWSER_PASTE_MAX ? { clipboard: text } : {}),
        },
        { ...key, type: "up" },
      );
    };
    document.addEventListener("paste", onPaste);
    return () => {
      node.removeEventListener("wheel", onWheel);
      document.removeEventListener("paste", onPaste);
      cancelAnimationFrame(frame.current);
      pendingMove.current = null;
      pendingPaste.current = null;
      keysDown.current.clear();
      buttonsDown.current.clear();
    };
  }, [enabled, flushMove, pointOf, send]);

  const mouse = (type: "down" | "up" | "move") => (event: React.MouseEvent) => {
    if (!enabled) return;
    const point = pointOf(event.clientX, event.clientY, type === "up");
    if (!point) return;
    if (type === "down") area.current?.focus({ preventScroll: true });
    if (type !== "move") event.preventDefault();
    const input: Gesture = {
      kind: "pointer",
      type,
      ...point,
      button:
        type === "move"
          ? heldButton(
              event.buttons &
                ((buttonsDown.current.has(0) ? 1 : 0) |
                  (buttonsDown.current.has(2) ? 2 : 0) |
                  (buttonsDown.current.has(1) ? 4 : 0)),
            )
          : (MOUSE_BUTTONS[event.button] ?? "left"),
      clickCount: type === "move" ? 0 : Math.min(3, Math.max(1, event.detail)),
      modifiers: modifiersOf(event),
    };
    if (type !== "move") {
      // A move with a held button belongs before its release, even inside the same display frame.
      flushMove();
      if (type === "down") {
        if (send(input)) buttonsDown.current.add(event.button);
      } else if (buttonsDown.current.delete(event.button)) send(input);
      return;
    }
    const waiting = pendingMove.current !== null;
    pendingMove.current = input;
    if (waiting) return;
    frame.current = requestAnimationFrame(flushMove);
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
        flushMove();
        send({ ...key, type: "down" }, { ...key, type: "up" });
      }
      return;
    }
    const identifier = event.code || event.key;
    if (type === "up" && !keysDown.current.delete(identifier)) return;
    event.preventDefault();
    event.stopPropagation();
    const text = type === "down" ? typedText(event) : undefined;
    flushMove();
    const accepted = send({
      ...pressed,
      type,
      ...(text ? { text } : {}),
      ...(command && type === "down" ? { command } : {}),
    });
    if (accepted && type === "down") keysDown.current.add(identifier);
  };

  return {
    ref: area,
    overloaded,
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
