import type { HostBrowserViewport, HostPageElement } from "@core/host";
import {
  ELEMENT_BUDGET,
  ELEMENT_SAFE_ATTRIBUTE_NAMES,
  ELEMENT_SECRET_PATTERNS,
  ELEMENT_STYLES,
  type PageElementAsk,
  type PageElementRef,
} from "@shared/pageElement";
import type { SessionSend } from "./taskBrowserFrames";

/**
 * Point at's Part of the page on a task page (docs/task-browser.md, "Picking an element"):
 * the element of the page's own document at a point of its viewport, the one a step from
 * another leads to, and a pick's whole read. Every read goes through the page protocol and
 * the host's own functions below, called on the element in a world of the host's own that
 * the page's script cannot see or reach; nothing in it writes to the page. A pick's React
 * components are the one read in the page's own world, since React keeps them there, and
 * it only reads.
 *
 * Nothing typed is read: a field, a list's choice or an editable part of the page is never
 * walked into, its value never read, and an element that holds one is named only by its
 * own attributes, since a name read from its content would carry what was typed.
 *
 * The selector, path and React read are ported from Orca's element grab (stablyai/orca,
 * `src/main/browser/element-grab/grab-guest-element-context-script.ts` and
 * `grab-guest-react-script.ts`, MIT, copyright Lovecast Inc.; its notice is in NOTICE).
 * The HTML is built fresh with safe attributes only, where Orca's keeps the page's own.
 */

const WORLD = "infinitary-point-at";
const GROUP = "infinitary-point-at";
/** A page that never answers the React read still gets its pick, without the React part. */
const REACT_WAIT_MS = 500;

const SAFE = JSON.stringify([...ELEMENT_SAFE_ATTRIBUTE_NAMES]);
const SECRETS = JSON.stringify(ELEMENT_SECRET_PATTERNS);

/**
 * Helpers every function below opens with. Plain script text, never a function's own
 * source, so a build's helpers never reach the page.
 */
const HELPERS = `
  var SAFE = new Set(${SAFE});
  var SECRETS = ${SECRETS};
  var SKIP = new Set(['script', 'style', 'noscript', 'template', 'link', 'meta', 'head']);
  var NOT_PICKED = new Set(['html', 'body', 'head', 'script', 'style', 'noscript', 'template', 'link', 'meta']);
  var VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'source', 'track', 'wbr']);
  var FIELDS = new Set(['input', 'textarea', 'select']);
  var TYPED_ROLES = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox']);
  function secret(value) {
    var lower = String(value || '').toLowerCase();
    for (var i = 0; i < SECRETS.length; i++) if (lower.indexOf(SECRETS[i]) !== -1) return true;
    return false;
  }
  function cut(text, max) { return text.length > max ? text.slice(0, max) : text; }
  function typed(el) {
    if (!el || el.nodeType !== 1) return false;
    if (FIELDS.has(el.tagName.toLowerCase())) return true;
    if (el.isContentEditable) return true;
    var role = el.getAttribute('role');
    return Boolean(role && TYPED_ROLES.has(role.toLowerCase()));
  }
  function parentOf(el) {
    if (el.parentElement) return el.parentElement;
    var root = el.parentNode;
    return root && root.nodeType === 11 && root.host ? root.host : null;
  }
  function picked(el) {
    return Boolean(el && el.nodeType === 1 && !NOT_PICKED.has(el.tagName.toLowerCase()));
  }
  function shown(el) { return el.getClientRects().length > 0; }
`;

/**
 * Called on a node of the page in the host's world: the element `mode` leads to from it,
 * or null. `settle` takes a node under a point to what a person would pick there: a text's
 * element, and an editable part's whole editing host rather than what was typed in it.
 */
const STEP = `function (mode) {
  ${HELPERS}
  var el = this;
  if (mode === 'settle') {
    if (el && el.nodeType === 3) el = el.parentElement;
    if (!el || el.nodeType !== 1) return null;
    var holder = el;
    for (var up = parentOf(el); up; up = parentOf(up)) if (typed(up)) holder = up;
    return picked(holder) ? holder : null;
  }
  if (!el || el.nodeType !== 1) return null;
  if (mode === 'parent') {
    var parent = parentOf(el);
    return picked(parent) ? parent : null;
  }
  if (mode === 'child') {
    if (typed(el)) return null;
    var kids = el.shadowRoot ? el.shadowRoot.children : el.children;
    for (var i = 0; i < kids.length; i++) if (picked(kids[i]) && shown(kids[i])) return kids[i];
    return null;
  }
  var next = mode === 'next';
  for (var sib = next ? el.nextElementSibling : el.previousElementSibling; sib;
       sib = next ? sib.nextElementSibling : sib.previousElementSibling) {
    if (picked(sib) && shown(sib)) return sib;
  }
  return null;
}`;

/** Called on an element in the host's world: its short label, as tag, id and steady classes. */
const LABEL = `function () {
  ${HELPERS}
  function steady(el, most) {
    var out = [];
    if (!el.classList) return out;
    for (var i = 0; i < el.classList.length && out.length < most; i++) {
      var c = el.classList[i];
      if (!c || c.length > 60 || secret(c)) continue;
      if (/^css-[a-z0-9]+$/i.test(c) || (/^[A-Za-z0-9_-]{12,}$/.test(c) && /\\d/.test(c) && /[A-Z]/.test(c))) continue;
      out.push(c);
    }
    return out;
  }
  var tag = this.tagName.toLowerCase();
  var id = this.id && !secret(this.id) ? '#' + cut(this.id, 60) : '';
  return cut(tag + id + steady(this, 2).map(function (c) { return '.' + c; }).join(''), 160);
}`;

/**
 * Called on an element in the host's world: a pick's read. The selector and path follow
 * Orca's; the HTML keeps safe attributes only, an address there without its query or
 * fragment, and nothing inside a field or editable part.
 */
const READ = `function (styleNames, budget) {
  ${HELPERS}
  var el = this;
  var doc = el.ownerDocument || document;
  function esc(value) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, function (ch) { return '\\\\' + ch; });
  }
  function steady(node, most) {
    var out = [];
    if (!node.classList) return out;
    for (var i = 0; i < node.classList.length && out.length < most; i++) {
      var c = node.classList[i];
      if (!c || c.length > 60 || secret(c)) continue;
      if (/^css-[a-z0-9]+$/i.test(c) || (/^[A-Za-z0-9_-]{12,}$/.test(c) && /\\d/.test(c) && /[A-Z]/.test(c))) continue;
      out.push(c);
    }
    return out;
  }
  function part(node) {
    var tag = node.tagName.toLowerCase();
    if (node.id && !secret(node.id)) return tag + '#' + esc(node.id);
    var classes = steady(node, 2);
    return tag + classes.map(function (c) { return '.' + esc(c); }).join('');
  }
  function unique(selector) {
    try { return doc.querySelectorAll(selector).length === 1; } catch (e) { return false; }
  }
  function nth(node) {
    var index = 1;
    for (var sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.tagName === node.tagName) index++;
    if (index > 1) return ':nth-of-type(' + index + ')';
    for (var after = node.nextElementSibling; after; after = after.nextElementSibling) if (after.tagName === node.tagName) return ':nth-of-type(1)';
    return '';
  }
  function selectorOf(node) {
    var parts = [];
    for (var at = node; at && at.nodeType === 1 && at !== doc.body && parts.length < 10; at = parentOf(at)) {
      var p = part(at);
      if (parentOf(at) && !unique([p].concat(parts).join(' > '))) p += nth(at);
      parts.unshift(p);
      var whole = parts.join(' > ');
      if (unique(whole)) return whole;
    }
    return parts.join(' > ') || node.tagName.toLowerCase();
  }
  function pathOf(node) {
    var parts = [];
    for (var at = node; at && at !== doc.documentElement && parts.length < 6; at = parentOf(at)) {
      var tag = at.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      var aria = at.getAttribute('aria-label');
      var role = at.getAttribute('role');
      var classes = steady(at, 1);
      var label = tag;
      if (at.id && !secret(at.id)) label = '#' + esc(at.id);
      else if (aria && !secret(aria)) label = tag + '[aria-label="' + cut(aria, 40).replace(/"/g, '\\\\"') + '"]';
      else if (role && !secret(role)) label = tag + '[role="' + cut(role, 30).replace(/"/g, '\\\\"') + '"]';
      else if (classes.length > 0) label = '.' + esc(classes[0]);
      parts.unshift(label);
    }
    return parts.join(' > ');
  }
  function bare(value) {
    try {
      var url = new URL(value, doc.baseURI);
      if (url.protocol === 'about:') return url.href === 'about:blank' ? 'about:blank' : '';
      if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'file:') return '';
      url.search = '';
      url.hash = '';
      return url.href;
    } catch (e) { return ''; }
  }
  function attrs(node) {
    var out = '';
    for (var i = 0; i < node.attributes.length; i++) {
      var a = node.attributes[i];
      var name = a.name.toLowerCase();
      if (!SAFE.has(name) && name.indexOf('aria-') !== 0) continue;
      var value = a.value;
      // An address loses its query and fragment first, where a token usually rides.
      if ((name === 'href' || name === 'src' || name === 'action') && value) value = bare(value);
      if (secret(value)) value = '[redacted]';
      out += ' ' + name + '="' + cut(value, 500).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '"';
    }
    return out;
  }
  function html(root) {
    var out = [];
    var size = 0;
    function put(text) { out.push(text); size += text.length; }
    function walk(node, depth) {
      if (size > budget.html) return;
      if (node.nodeType === 3) {
        var words = node.data.replace(/\\s+/g, ' ');
        if (words.trim()) put(words.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
        return;
      }
      if (node.nodeType !== 1) return;
      var tag = node.tagName.toLowerCase();
      if (SKIP.has(tag)) return;
      put('<' + tag + attrs(node) + '>');
      if (VOID.has(tag)) return;
      if (!typed(node) && tag !== 'svg' && depth < 12) {
        var kids = node.childNodes;
        for (var i = 0; i < kids.length && size <= budget.html; i++) walk(kids[i], depth + 1);
      }
      put('</' + tag + '>');
    }
    walk(root, 0);
    return out.join('');
  }
  function text(root) {
    if (typed(root)) return '';
    var out = [];
    var seen = 0;
    function walk(node) {
      if (seen >= 80) return;
      if (node.nodeType === 3) {
        seen++;
        var words = node.data.replace(/\\s+/g, ' ').trim();
        if (words) out.push(words);
        return;
      }
      if (node.nodeType !== 1 || SKIP.has(node.tagName.toLowerCase()) || typed(node)) return;
      for (var i = 0; i < node.childNodes.length && seen < 80; i++) walk(node.childNodes[i]);
    }
    walk(root);
    return cut(out.join(' '), budget.text + 1);
  }
  var styles = {};
  var computed = (doc.defaultView || window).getComputedStyle(el);
  for (var s = 0; s < styleNames.length; s++) {
    var value = computed.getPropertyValue(styleNames[s]);
    if (value) styles[styleNames[s]] = cut(value, budget.style + 1);
  }
  var holds = Boolean(el.querySelector('input, textarea, select, [contenteditable], [role="textbox"], [role="searchbox"], [role="spinbutton"], [role="combobox"]'));
  var own = ['aria-label', 'title', 'alt'].map(function (n) { return el.getAttribute(n) || ''; }).filter(function (v) { return v && !secret(v); })[0] || '';
  return {
    tag: el.tagName.toLowerCase(),
    selector: cut(selectorOf(el), budget.selector + 1),
    path: cut(pathOf(el), budget.path + 1),
    html: html(el),
    text: text(el),
    styles: styles,
    editable: Boolean(el.isContentEditable) && !(FIELDS.has(el.tagName.toLowerCase())),
    holdsTyped: holds,
    ownName: cut(own, 240)
  };
}`;

/**
 * Called on an element in the page's own world, where React keeps its components: their
 * names outermost first, and the source file and line that drew it where the build says,
 * from React 18's \`_debugSource\` or React 19's \`_debugStack\`. Reads only.
 */
const REACT = `function () {
  ${HELPERS}
  function fiberOf(el) {
    var keys = Object.keys(el);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf('__reactFiber$') === 0 || keys[i].indexOf('__reactInternalInstance$') === 0) {
        try { return el[keys[i]] || null; } catch (e) { return null; }
      }
    }
    return null;
  }
  function nameOf(fiber) {
    var type = fiber.type || fiber.elementType;
    if (!type || typeof type === 'string') return null;
    if (type.displayName || type.name) return type.displayName || type.name;
    if (type.render && (type.render.displayName || type.render.name)) return type.render.displayName || type.render.name;
    if (type.type && (type.type.displayName || type.type.name)) return type.type.displayName || type.type.name;
    return null;
  }
  function skipped(name) {
    if (!name || name.length <= 2) return true;
    return /^(Fragment|Root|Routes|Route|Outlet|Provider|Consumer|Profiler|Suspense)$/.test(name) ||
      /(?:Boundary|BoundaryHandler|Router|Provider|Consumer|Context|Wrapper)$/.test(name) ||
      /^(Inner|Outer|Client|Server|RSC|Dev|React|Hot)/.test(name);
  }
  function clean(file) {
    return String(file)
      .replace(/[?#].*$/, '')
      .replace(/^turbopack:\\/\\/\\/\\[project\\]\\//, '')
      .replace(/^webpack-internal:\\/\\/\\/\\.\\//, '')
      .replace(/^webpack-internal:\\/\\/\\//, '')
      .replace(/^webpack:\\/\\/\\/\\.\\//, '')
      .replace(/^webpack:\\/\\/\\//, '')
      .replace(/^turbopack:\\/\\/\\//, '')
      .replace(/^https?:\\/\\/[^/]+\\//, '')
      .replace(/^file:\\/\\/\\//, '/')
      .replace(/^\\([^)]+\\)\\/\\.\\//, '')
      .replace(/^\\.\\//, '');
  }
  function fromStack(stack) {
    var lines = String(stack || '').split('\\n');
    for (var i = 0; i < lines.length; i++) {
      var found = /\\(?([^()\\s]+):(\\d+):(\\d+)\\)?\\s*$/.exec(lines[i].trim());
      if (!found || !/^\\s*at /.test(lines[i])) continue;
      var file = found[1];
      if (/node_modules|\\/\\.vite\\/deps\\/|react-dom|react_jsx|jsx-dev-runtime|react-stack/.test(file)) continue;
      return clean(file) + ':' + found[2] + ':' + found[3];
    }
    return '';
  }
  try {
    var fiber = fiberOf(this);
    var names = [];
    var source = '';
    for (var depth = 0; fiber && depth < 35; depth++) {
      var name = nameOf(fiber);
      if (name && !skipped(name) && names.indexOf(name) === -1 && names.length < 6) names.push(name);
      if (!source) {
        var debug = fiber._debugSource || (fiber._debugOwner && fiber._debugOwner._debugSource);
        if (debug && debug.fileName && debug.lineNumber) {
          source = clean(debug.fileName) + ':' + debug.lineNumber + (debug.columnNumber !== undefined ? ':' + debug.columnNumber : '');
        } else if (fiber._debugStack) {
          source = fromStack(fiber._debugStack.stack);
        }
        if (secret(source)) source = '';
      }
      fiber = fiber.return;
    }
    return {
      react: names.slice().reverse().map(function (n) { return '<' + n + '>'; }).join(' '),
      source: source
    };
  } catch (e) {
    return { react: '', source: '' };
  }
}`;

type Box = { x: number; y: number; width: number; height: number };
type CallAnswer<T> = {
  result?: { objectId?: string; value?: T; subtype?: string };
  exceptionDetails?: unknown;
};

/**
 * Part of the page's reads of one page. `sendTo` reaches the page's own document; `size`
 * says the viewport a box is cut to. An element inside a frame from another site picks as
 * that frame, since its document answers in a session of its own.
 */
export function pageElements(
  sendTo: SessionSend,
  size: () => HostBrowserViewport,
  alive: () => boolean,
): (ask: PageElementAsk) => Promise<HostPageElement | null> {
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

  /** The node in the host's world of its frame, trying a new world once when the kept one is gone. */
  const resolve = async (ref: PageElementRef, group: string): Promise<string | undefined> => {
    for (const fresh of [false, true]) {
      try {
        const executionContextId = await world(ref.frame, fresh);
        const { object } = await sendTo<{ object?: { objectId?: string } }>("DOM.resolveNode", {
          backendNodeId: ref.node,
          executionContextId,
          objectGroup: group,
        });
        if (object?.objectId) return object.objectId;
      } catch {
        worlds.delete(ref.frame);
      }
    }
    return undefined;
  };

  const call = async <T>(
    group: string,
    objectId: string,
    declaration: string,
    args: unknown[] = [],
    byValue = true,
  ): Promise<CallAnswer<T>["result"]> => {
    const answer = await sendTo<CallAnswer<T>>("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: declaration,
      arguments: args.map((value) => ({ value })),
      returnByValue: byValue,
      objectGroup: group,
      silent: true,
    });
    return answer.exceptionDetails ? undefined : answer.result;
  };

  /** The element a function answers, as the browser's own number for it. */
  const nodeOf = async (objectId: string | undefined): Promise<number | undefined> => {
    if (!objectId) return undefined;
    const { node } = await sendTo<{ node?: { backendNodeId?: number } }>("DOM.describeNode", {
      objectId,
    });
    return node?.backendNodeId;
  };

  /** The part of the element the viewport shows, round all its boxes; null when none shows. */
  const boxOf = async (node: number): Promise<Box | null> => {
    try {
      const { quads } = await sendTo<{ quads?: number[][] }>("DOM.getContentQuads", {
        backendNodeId: node,
      });
      const points = (quads ?? []).filter((quad) => quad.length >= 8);
      if (points.length === 0) return null;
      const xs = points.flatMap((quad) => [quad[0], quad[2], quad[4], quad[6]] as number[]);
      const ys = points.flatMap((quad) => [quad[1], quad[3], quad[5], quad[7]] as number[]);
      const { width, height } = size();
      const left = Math.max(0, Math.min(...xs));
      const top = Math.max(0, Math.min(...ys));
      const right = Math.min(width, Math.max(...xs));
      const bottom = Math.min(height, Math.max(...ys));
      if (right - left < 1 || bottom - top < 1) return null;
      return { x: left, y: top, width: right - left, height: bottom - top };
    } catch {
      return null;
    }
  };

  /** Role and name as the page's accessibility tree has them, read for a pick only. */
  const named = async (node: number): Promise<{ role: string; name: string }> => {
    try {
      const { nodes } = await sendTo<{
        nodes?: {
          backendDOMNodeId?: number;
          role?: { value?: unknown };
          name?: { value?: unknown };
        }[];
      }>("Accessibility.getPartialAXTree", { backendNodeId: node, fetchRelatives: false });
      const own = nodes?.find((each) => each.backendDOMNodeId === node) ?? nodes?.[0];
      const role = own?.role?.value;
      const name = own?.name?.value;
      return {
        role: typeof role === "string" ? role : "",
        name: typeof name === "string" ? name.replace(/\s+/g, " ").trim() : "",
      };
    } catch {
      return { role: "", name: "" };
    }
  };

  /** The React read in the page's own world, given up after a short wait. */
  const reactOf = async (
    node: number,
    group: string,
  ): Promise<{ react?: unknown; source?: unknown }> => {
    const read = (async () => {
      const { object } = await sendTo<{ object?: { objectId?: string } }>("DOM.resolveNode", {
        backendNodeId: node,
        objectGroup: group,
      });
      if (!object?.objectId) return {};
      const result = await call<{ react?: unknown; source?: unknown }>(
        group,
        object.objectId,
        REACT,
      );
      return result?.value ?? {};
    })().catch(() => ({}));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Record<string, never>>((done) => {
      timer = setTimeout(() => done({}), REACT_WAIT_MS);
    });
    try {
      return await Promise.race([read, late]);
    } finally {
      clearTimeout(timer);
    }
  };

  const ask = async (asked: PageElementAsk, group: string): Promise<HostPageElement | null> => {
    let ref: PageElementRef | undefined;
    if ("at" in asked) {
      const at = await sendTo<{ backendNodeId?: number; frameId?: string }>(
        "DOM.getNodeForLocation",
        {
          x: Math.round(asked.at.x),
          y: Math.round(asked.at.y),
          includeUserAgentShadowDOM: false,
          ignorePointerEventsNone: true,
        },
      );
      if (!at.backendNodeId || !at.frameId) return null;
      const object = await resolve({ node: at.backendNodeId, frame: at.frameId }, group);
      const settled = object
        ? await call<never>(group, object, STEP, ["settle"], false).then((result) =>
            result?.objectId ? nodeOf(result.objectId) : undefined,
          )
        : undefined;
      if (settled) ref = { node: settled, frame: at.frameId };
    } else if ("step" in asked) {
      const object = await resolve(asked.from, group);
      const stepped = object
        ? await call<never>(group, object, STEP, [asked.step], false).then((result) =>
            result?.objectId ? nodeOf(result.objectId) : undefined,
          )
        : undefined;
      if (stepped) ref = { node: stepped, frame: asked.from.frame };
    } else {
      ref = asked.pick;
    }
    if (!ref) return null;
    const box = await boxOf(ref.node);
    const object = box ? await resolve(ref, group) : undefined;
    if (!box || !object) return null;
    const label = (await call<string>(group, object, LABEL))?.value;
    if (!("pick" in asked)) return { ref, box, label: typeof label === "string" ? label : "" };
    const read = (
      await call<Record<string, unknown>>(group, object, READ, [
        [...ELEMENT_STYLES],
        {
          html: ELEMENT_BUDGET.html,
          text: ELEMENT_BUDGET.text,
          selector: ELEMENT_BUDGET.selector,
          path: ELEMENT_BUDGET.path,
          style: ELEMENT_BUDGET.style,
        },
      ])
    )?.value;
    if (!read || typeof read !== "object") return null;
    const { role, name } = await named(ref.node);
    const react = await reactOf(ref.node, group);
    // An editable part that is no field may be named by what was typed into it, and an
    // element holding a field by that field's value: those keep only a name of their own.
    const ownName = typeof read.ownName === "string" ? read.ownName : "";
    const fromContent = read.editable === true || read.holdsTyped === true;
    return {
      ref,
      box,
      label: typeof label === "string" ? label : "",
      element: {
        ...read,
        role,
        name: fromContent ? ownName : name,
        box,
        react: react.react,
        source: react.source,
      },
    };
  };

  let asks = 0;
  return async (asked) => {
    if (!alive()) return null;
    // Each ask holds its page objects in a group of its own: the pointer's light-ups overlap a
    // pick, and releasing one shared group would free the objects a pick is still reading.
    asks += 1;
    const group = `${GROUP}-${asks}`;
    try {
      return await ask(asked, group);
    } catch {
      return null;
    } finally {
      void sendTo("Runtime.releaseObjectGroup", { objectGroup: group }).catch(() => undefined);
    }
  };
}
