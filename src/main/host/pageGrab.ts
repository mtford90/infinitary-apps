import { HELD_STYLES } from "@core/browser/heldPage";
import { type PageSnapshot, snapshotInPagePixels, snapshotRatio } from "@core/browser/reading";
import type { HostPageName } from "@core/host";
import { ELEMENT_SECRET_PATTERNS } from "@shared/pageElement";
import type { SessionSend } from "./taskBrowserFrames";

/**
 * Point at's Part of the page on a task page (docs/task-browser.md, "Picking an element"): the
 * host's reads of the page the core holds a picture of (`src/core/browser/heldPage.ts`). Every
 * read goes through the page protocol and writes nothing to the page: one snapshot of its
 * documents, the browser's own hit test at a point, a node's role and name with the source the
 * browser read it from, and the page's layout as one key, read in a world of the host's own that
 * the page's script cannot see or reach. A pick's React components are the one read in the
 * page's own world, since React keeps them there, and it only reads.
 *
 * The React read is ported from Orca's element grab (stablyai/orca,
 * `src/main/browser/element-grab/grab-guest-react-script.ts`, MIT, copyright Lovecast Inc.; its
 * notice is in NOTICE).
 */

const WORLD = "infinitary-point-at";
const GROUP = "infinitary-point-at";
/** A page that never answers the React read still gets its pick, without the React part. */
const REACT_WAIT_MS = 500;

/**
 * Called on an element in the page's own world, where React keeps its components, always under
 * the browser's side-effect check (`throwOnSideEffect`), which stops the call at the first thing
 * it would change, the page's own functions included. Each property is read only where the
 * object holds it as a plain value, so no getter of the page's runs; a proxy fails the check.
 *
 * `read` answers the components' names outermost first and React 18's `_debugSource` where the
 * build keeps one; `stack` answers React 19's `_debugStack` itself, an error whose stack the
 * protocol describes without calling into the page (`stackSource`).
 */
const REACT = `function (want) {
  function own(holder, key) {
    if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return undefined;
    var found = Object.getOwnPropertyDescriptor(holder, key);
    return found && 'value' in found ? found.value : undefined;
  }
  function fiberOf(el) {
    var keys = Object.keys(el);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf('__reactFiber$') === 0 || keys[i].indexOf('__reactInternalInstance$') === 0) {
        return own(el, keys[i]) || null;
      }
    }
    return null;
  }
  function named(of) {
    var name = own(of, 'displayName') || own(of, 'name');
    return typeof name === 'string' && name ? name : null;
  }
  function nameOf(fiber) {
    var type = own(fiber, 'type') || own(fiber, 'elementType');
    if (!type || typeof type === 'string') return null;
    return named(type) || named(own(type, 'render')) || named(own(type, 'type'));
  }
  function skipped(name) {
    if (!name || name.length <= 2) return true;
    return /^(Fragment|Root|Routes|Route|Outlet|Provider|Consumer|Profiler|Suspense)$/.test(name) ||
      /(?:Boundary|BoundaryHandler|Router|Provider|Consumer|Context|Wrapper)$/.test(name) ||
      /^(Inner|Outer|Client|Server|RSC|Dev|React|Hot)/.test(name);
  }
  var fiber = fiberOf(this);
  var names = [];
  var file = '';
  var line = 0;
  var column = 0;
  var stack = null;
  for (var depth = 0; fiber && depth < 35; depth++) {
    var name = nameOf(fiber);
    if (name && !skipped(name) && names.indexOf(name) === -1 && names.length < 6) names.push(name);
    if (!file && !stack) {
      var debug = own(fiber, '_debugSource') || own(own(fiber, '_debugOwner'), '_debugSource');
      var debugFile = own(debug, 'fileName');
      var debugLine = own(debug, 'lineNumber');
      if (typeof debugFile === 'string' && debugFile && typeof debugLine === 'number') {
        file = debugFile;
        line = debugLine;
        var debugColumn = own(debug, 'columnNumber');
        column = typeof debugColumn === 'number' ? debugColumn : 0;
      } else {
        stack = own(fiber, '_debugStack') || null;
      }
    }
    fiber = own(fiber, 'return');
  }
  if (want === 'stack') return stack;
  return {
    react: names.slice().reverse().map(function (n) { return '<' + n + '>'; }).join(' '),
    file: file,
    line: line,
    column: column,
    stack: Boolean(stack)
  };
}`;

/**
 * Evaluated in the host's world of the page's own frame: the page's state as one key, from its
 * address, scroll, viewport, the media it matches, every element's box, every style rule the
 * page can read as it reads now, which elements are hovered, pressed, focused, checked or open
 * and which elements its animations move, each element by an identity the host's world keeps for
 * it, so a state passed to another element in the same box is a new key, through open shadow
 * roots and the frames of its own site, with the page's revision, so a key read before and after
 * a read says the page did not change in between. The revision counts
 * every change to the page's elements, their attributes and text that a watcher kept in the
 * host's world has seen since its first read, and each document or shadow root it comes to
 * watch: a change that keeps every box, such as a new colour, a hidden part or other text, is a
 * new revision. A style rule changed in place, or a part a person or script hovers, focuses,
 * checks or opens, changes no element the watcher sees, so the rules and those states are read
 * as they are. What a canvas or a video draws is left out: no element read says it. A new world
 * starts its count again under a new name, so no key read in an earlier one matches. It only
 * reads and watches. An animation that never ends, a spinner, is left out with what it holds, unless it
 * holds a field; any other animation adds its state and progress, so a running one is a page
 * still moving and a paused one set to another moment is a new key. A page past the element
 * limit answers no key, so nothing of it can be picked.
 */
const LAYOUT = `(function () {
  var LIMIT = 50000;
  var a = 2166136261;
  var b = 5381;
  var seen = 0;
  var state = globalThis.__infinitaryPointAt;
  if (!state) {
    state = {
      name: Math.random().toString(36).slice(2, 12),
      revision: 0,
      watched: new WeakSet(),
      ids: new WeakMap(),
      next: 0
    };
    state.watcher = new MutationObserver(function (records) { state.revision += records.length; });
    globalThis.__infinitaryPointAt = state;
  }
  function watch(root) {
    if (state.watched.has(root)) return;
    state.watched.add(root);
    state.revision += 1;
    state.watcher.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  function mix(n) {
    n = n | 0;
    a = Math.imul(a ^ n, 16777619) >>> 0;
    b = (Math.imul(b, 33) + n) >>> 0;
  }
  function words(text) {
    for (var i = 0; i < text.length; i++) mix(text.charCodeAt(i));
  }
  function element(el) {
    var id = state.ids.get(el);
    if (id === undefined) {
      state.next += 1;
      id = state.next;
      state.ids.set(el, id);
    }
    mix(id);
  }
  function endless(doc) {
    var kept = [];
    var all = doc.getAnimations ? doc.getAnimations() : [];
    for (var i = 0; i < all.length; i++) {
      var effect = all[i].effect;
      var target = effect && effect.target;
      var timing = effect && effect.getComputedTiming ? effect.getComputedTiming() : {};
      if (all[i].playState === 'running' && target && timing.iterations === Infinity &&
        !target.querySelector('input, textarea, select, [contenteditable]')) {
        kept.push(target);
        continue;
      }
      if (target) element(target);
      else mix(-1);
      words(all[i].playState);
      mix(Math.round(Number(all[i].currentTime) || 0));
    }
    return kept;
  }
  // An imported sheet is read inside the rule that imports it.
  function rulesOf(list, depth) {
    mix(list.length);
    for (var i = 0; i < list.length; i++) {
      var sheet = list[i];
      mix(sheet.disabled ? 1 : 0);
      words(sheet.media ? sheet.media.mediaText : '');
      var rules = null;
      try { rules = sheet.cssRules; } catch (e) { rules = null; }
      if (!rules) { mix(-1); continue; }
      mix(rules.length);
      for (var r = 0; r < rules.length; r++) {
        words(rules[r].cssText);
        if (rules[r].styleSheet && depth < 8) rulesOf([rules[r].styleSheet], depth + 1);
      }
    }
  }
  var STATES = [':hover', ':active', ':focus', ':focus-visible', ':focus-within', ':checked',
    ':indeterminate', ':placeholder-shown', ':invalid', ':autofill', ':popover-open', ':modal',
    ':open', ':fullscreen', ':playing', ':target', ':user-invalid', ':user-valid'];
  function states(root) {
    for (var s = 0; s < STATES.length; s++) {
      var on = null;
      // A state this engine does not know is no selector to it.
      try { on = root.querySelectorAll(STATES[s]); } catch (e) { on = null; }
      mix(on ? on.length : -1);
      for (var i = 0; on && i < on.length; i++) element(on[i]);
    }
  }
  function sheets(root) {
    rulesOf(root.styleSheets || [], 0);
    rulesOf(root.adoptedStyleSheets || [], 0);
    states(root);
  }
  function walk(root, depth, spinning) {
    watch(root);
    sheets(root);
    var all = root.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      seen += 1;
      if (seen > LIMIT) return false;
      var still = true;
      for (var s = 0; s < spinning.length; s++) {
        if (spinning[s] === el || spinning[s].contains(el)) still = false;
      }
      if (!still) continue;
      var box = el.getBoundingClientRect();
      mix(Math.round(box.left));
      mix(Math.round(box.top));
      mix(Math.round(box.width));
      mix(Math.round(box.height));
      if (el.shadowRoot && !walk(el.shadowRoot, depth, spinning)) return false;
      if (depth < 3 && (el.tagName === 'IFRAME' || el.tagName === 'FRAME')) {
        var inner = null;
        try { inner = el.contentDocument; } catch (e) { inner = null; }
        if (inner && inner.defaultView) {
          mix(Math.round(inner.defaultView.scrollX));
          mix(Math.round(inner.defaultView.scrollY));
          if (!walk(inner, depth + 1, endless(inner))) return false;
        }
      }
    }
    return true;
  }
  words(location.href);
  mix(Math.round(scrollX));
  mix(Math.round(scrollY));
  mix(innerWidth);
  mix(innerHeight);
  var MEDIA = ['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)',
    '(forced-colors: active)', '(prefers-contrast: more)'];
  for (var m = 0; m < MEDIA.length; m++) mix(matchMedia(MEDIA[m]).matches ? 1 : 0);
  if (!walk(document, 0, endless(document))) return '';
  state.revision += state.watcher.takeRecords().length;
  return ('0000000' + a.toString(16)).slice(-8) + ('0000000' + b.toString(16)).slice(-8) +
    seen.toString(36) + '.' + state.revision.toString(36) + '.' + state.name;
})()`;

/** A source file as its project names it: without the dev server's address, its query, or a bundler's prefix. */
function sourceFile(file: string): string {
  return file
    .replace(/[?#].*$/, "")
    .replace(/^turbopack:\/\/\/\[project\]\//, "")
    .replace(/^webpack-internal:\/\/\/\.\//, "")
    .replace(/^webpack-internal:\/\/\//, "")
    .replace(/^webpack:\/\/\/\.\//, "")
    .replace(/^webpack:\/\/\//, "")
    .replace(/^turbopack:\/\/\//, "")
    .replace(/^https?:\/\/[^/]+\//, "")
    .replace(/^file:\/\/\//, "/")
    .replace(/^\([^)]+\)\/\.\//, "")
    .replace(/^\.\//, "");
}

/** The first frame of a React 19 `_debugStack` in the page's own code, past React's and the bundler's. */
export function stackSource(stack: string): string {
  for (const line of stack.split("\n")) {
    const found = /\(?([^()\s]+):(\d+):(\d+)\)?\s*$/.exec(line.trim());
    if (!found || !/^\s*at /.test(line)) continue;
    const [, file = "", row, column] = found;
    if (/node_modules|\/\.vite\/deps\/|react-dom|react_jsx|jsx-dev-runtime|react-stack/.test(file))
      continue;
    return `${sourceFile(file)}:${row}:${column}`;
  }
  return "";
}

/** Whether a value holds a credential-shaped name (`ELEMENT_SECRET_PATTERNS`), which a pick never carries. */
const holdsSecret = (value: string): boolean =>
  ELEMENT_SECRET_PATTERNS.some((pattern) => value.toLowerCase().includes(pattern));

type CallAnswer<T> = {
  result?: { objectId?: string; value?: T; subtype?: string; description?: string };
  exceptionDetails?: unknown;
};

/** One of the ways the browser's accessibility tree says it read a name, as the protocol gives it. */
type NameSource = {
  type?: string;
  attribute?: string;
  nativeSource?: string;
  superseded?: boolean;
  invalid?: boolean;
  value?: { value?: unknown };
  attributeValue?: { relatedNodes?: { backendDOMNodeId?: number }[] };
  nativeSourceValue?: { relatedNodes?: { backendDOMNodeId?: number }[] };
};

/**
 * Part of the page's reads of one page. `sendTo` reaches the page's own document, whose snapshot
 * carries the frames that run in its process; a frame from another site is one part.
 */
export function pageElements(
  sendTo: SessionSend,
  alive: () => boolean,
): {
  layout: () => Promise<string | null>;
  snapshot: () => Promise<PageSnapshot | null>;
  nodeAt: (point: { x: number; y: number }) => Promise<{ node: number; frame: string } | null>;
  nameOf: (node: number) => Promise<HostPageName | null>;
  reactOf: (node: number) => Promise<{ react?: string; source?: string }>;
} {
  /** The host's world in each frame: made once, made again after the frame's document changed. */
  const worlds = new Map<string, number>();

  const world = async (frame: string, fresh: boolean): Promise<number> => {
    const kept = worlds.get(frame);
    if (kept !== undefined && !fresh) return kept;
    const { executionContextId } = await sendTo<{ executionContextId: number }>(
      "Page.createIsolatedWorld",
      { frameId: frame, worldName: WORLD, grantUniveralAccess: false },
    );
    worlds.set(frame, executionContextId);
    return executionContextId;
  };

  const call = async <T>(
    group: string,
    objectId: string,
    declaration: string,
    args: unknown[],
    byValue: boolean,
  ): Promise<CallAnswer<T>["result"]> => {
    const answer = await sendTo<CallAnswer<T>>("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: declaration,
      arguments: args.map((value) => ({ value })),
      returnByValue: byValue,
      objectGroup: group,
      silent: true,
      throwOnSideEffect: true,
    });
    return answer.exceptionDetails ? undefined : answer.result;
  };

  /** Every document the page's process lays out, with the styles the hold reads (`HELD_STYLES`). */
  const snapshot = async (): Promise<PageSnapshot | null> => {
    if (!alive()) return null;
    try {
      const taken = await sendTo<PageSnapshot>("DOMSnapshot.captureSnapshot", {
        computedStyles: [...HELD_STYLES],
        includeDOMRects: false,
      });
      return snapshotInPagePixels(taken, snapshotRatio(await sendTo("Page.getLayoutMetrics")));
    } catch {
      return null;
    }
  };

  /** The node the browser's own hit test finds at a point, past parts that take no pointer. */
  const nodeAt = async (point: {
    x: number;
    y: number;
  }): Promise<{ node: number; frame: string } | null> => {
    if (!alive()) return null;
    try {
      const at = await sendTo<{ backendNodeId?: number; frameId?: string }>(
        "DOM.getNodeForLocation",
        {
          x: Math.round(point.x),
          y: Math.round(point.y),
          includeUserAgentShadowDOM: false,
          ignorePointerEventsNone: true,
        },
      );
      return at.backendNodeId && at.frameId ? { node: at.backendNodeId, frame: at.frameId } : null;
    } catch {
      return null;
    }
  };

  /**
   * Role and name as the page's accessibility tree has them, with the source the browser took
   * the name from: the first way it lists that gave words no later way superseded, as the
   * browser lists them from the one it tries first.
   */
  const nameOf = async (node: number): Promise<HostPageName | null> => {
    if (!alive()) return null;
    try {
      const { nodes } = await sendTo<{
        nodes?: {
          backendDOMNodeId?: number;
          role?: { value?: unknown };
          name?: { value?: unknown; sources?: NameSource[] };
        }[];
      }>("Accessibility.getPartialAXTree", { backendNodeId: node, fetchRelatives: false });
      const own = nodes?.find((each) => each.backendDOMNodeId === node);
      if (!own) return null;
      const role = typeof own.role?.value === "string" ? own.role.value : "";
      const name =
        typeof own.name?.value === "string" ? own.name.value.replace(/\s+/g, " ").trim() : "";
      const won = own.name?.sources?.find(
        (source) =>
          !source.superseded &&
          !source.invalid &&
          typeof source.value?.value === "string" &&
          source.value.value !== "",
      );
      if (!won?.type) return { role, name };
      const related = (
        won.attributeValue?.relatedNodes ??
        won.nativeSourceValue?.relatedNodes ??
        []
      ).flatMap((each) =>
        typeof each.backendDOMNodeId === "number" ? [each.backendDOMNodeId] : [],
      );
      return {
        role,
        name,
        source: {
          type: won.type,
          ...(won.attribute ? { attribute: won.attribute } : {}),
          ...(won.nativeSource ? { native: won.nativeSource } : {}),
          ...(related.length > 0 ? { related } : {}),
        },
      };
    } catch {
      return null;
    }
  };

  /** The React read in the page's own world (`REACT`), always under the side-effect check. */
  const reactRead = async (
    node: number,
    group: string,
  ): Promise<{ react?: string; source?: string }> => {
    const { object } = await sendTo<{ object?: { objectId?: string } }>("DOM.resolveNode", {
      backendNodeId: node,
      objectGroup: group,
    });
    if (!object?.objectId) return {};
    const found = (
      await call<{
        react?: unknown;
        file?: unknown;
        line?: unknown;
        column?: unknown;
        stack?: unknown;
      }>(group, object.objectId, REACT, ["read"], true)
    )?.value;
    if (!found) return {};
    let source = "";
    if (typeof found.file === "string" && found.file && typeof found.line === "number") {
      source = `${sourceFile(found.file)}:${found.line}${typeof found.column === "number" && found.column > 0 ? `:${found.column}` : ""}`;
    } else if (found.stack === true) {
      const error = await call<never>(group, object.objectId, REACT, ["stack"], false);
      if (error?.subtype === "error" && typeof error.description === "string")
        source = stackSource(error.description);
    }
    return {
      ...(typeof found.react === "string" && found.react ? { react: found.react } : {}),
      ...(source && !holdsSecret(source) ? { source } : {}),
    };
  };

  let asks = 0;
  /**
   * A pick's React read, given up after a short wait: a page whose read the side-effect check
   * stops, or that never answers, gets its pick without the React part. Each read holds its page
   * objects in a group of its own, released after it.
   */
  const reactOf = async (node: number): Promise<{ react?: string; source?: string }> => {
    if (!alive()) return {};
    asks += 1;
    const group = `${GROUP}-${asks}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Record<string, never>>((done) => {
      timer = setTimeout(() => done({}), REACT_WAIT_MS);
    });
    try {
      return await Promise.race([reactRead(node, group).catch(() => ({})), late]);
    } finally {
      clearTimeout(timer);
      void sendTo("Runtime.releaseObjectGroup", { objectGroup: group }).catch(() => undefined);
    }
  };

  /** The page's layout key (`LAYOUT`), in the host's world of its own frame; null when unread. */
  const layout = async (): Promise<string | null> => {
    if (!alive()) return null;
    try {
      const { frameTree } = await sendTo<{ frameTree?: { frame?: { id?: string } } }>(
        "Page.getFrameTree",
      );
      const frame = frameTree?.frame?.id;
      if (!frame) return null;
      for (const fresh of [false, true]) {
        try {
          const contextId = await world(frame, fresh);
          const answer = await sendTo<CallAnswer<string>>("Runtime.evaluate", {
            expression: LAYOUT,
            contextId,
            returnByValue: true,
            silent: true,
          });
          if (answer.exceptionDetails) return null;
          const key = answer.result?.value;
          return typeof key === "string" && key ? key : null;
        } catch {
          worlds.delete(frame);
        }
      }
      return null;
    } catch {
      return null;
    }
  };

  return { layout, snapshot, nodeAt, nameOf, reactOf };
}
