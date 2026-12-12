import type { HostBrowserViewport, HostPageElement } from "@core/host";
import {
  ELEMENT_BUDGET,
  ELEMENT_SAFE_ATTRIBUTE_NAMES,
  ELEMENT_SECRET_PATTERNS,
  ELEMENT_STYLES,
  ELEMENT_VALUE_ATTRIBUTE_NAMES,
  type PageElementQuestion,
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
 * walked into, its value never read, and an element that holds one, or whose name the page
 * reads from one elsewhere, is named only by its own attributes, since a name read from
 * that content would carry what was typed.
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
const VALUED = JSON.stringify([...ELEMENT_VALUE_ATTRIBUTE_NAMES]);
const SECRETS = JSON.stringify(ELEMENT_SECRET_PATTERNS);

/**
 * Helpers every function below opens with. Plain script text, never a function's own
 * source, so a build's helpers never reach the page.
 */
const HELPERS = `
  var SAFE = new Set(${SAFE});
  var VALUED = new Set(${VALUED});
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
  var TYPED_SELECTOR = 'input, textarea, select, [contenteditable], [role="textbox"], [role="searchbox"], [role="spinbutton"], [role="combobox"]';
  function typed(el) {
    if (!el || el.nodeType !== 1) return false;
    if (FIELDS.has(el.tagName.toLowerCase())) return true;
    if (el.isContentEditable) return true;
    var role = el.getAttribute('role');
    return Boolean(role && TYPED_ROLES.has(role.toLowerCase()));
  }
  function holdsTyped(el) {
    return typed(el) || Boolean(el.querySelector && el.querySelector(TYPED_SELECTOR));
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
 * fragment, and nothing inside a field or editable part. Its words read as the page lays them
 * out: texts in one line of words, inside the nearest element not laid out inline, run on as
 * drawn, and others are apart, read from the very texts the HTML holds and cut to their budget
 * by the core. `around` holds the texts of the part's first and last lines just before and after
 * it, so the core can tell a key the part shows only a piece of, and `runs` each text the part
 * lays out, so it can tell where one text meets the next, and `ways` the same for each part a
 * name is read from; the core reads them and sends none.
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
  // A part inside a shadow tree is found from that tree's root, which a selector cannot cross.
  var tree = el.getRootNode ? el.getRootNode() : doc;
  function unique(selector) {
    try { return tree.querySelectorAll(selector).length === 1; } catch (e) { return false; }
  }
  function finds(selector) {
    try {
      var found = tree.querySelectorAll(selector);
      return found.length === 1 && found[0] === el;
    } catch (e) { return false; }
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
    for (var at = node; at && at.nodeType === 1 && at !== doc.body && parts.length < 10; at = at.parentElement) {
      var p = part(at);
      if (at.parentNode && !unique([p].concat(parts).join(' > '))) p += nth(at);
      parts.unshift(p);
      var whole = parts.join(' > ');
      if (finds(whole)) return whole;
    }
    // No selector finds it alone: none is given, and its path says where it is.
    return '';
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
      url.username = '';
      url.password = '';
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
      if ((!SAFE.has(name) && name.indexOf('aria-') !== 0) || VALUED.has(name)) continue;
      var value = a.value;
      // An address loses its user, password, query and fragment first, where a token usually rides.
      if ((name === 'href' || name === 'src' || name === 'action') && value) value = bare(value);
      if (secret(value)) value = '[redacted]';
      out += ' ' + name + '="' + cut(value, 500).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '"';
    }
    return out;
  }
  // The texts the pick's HTML holds in order, with null where a line of words breaks inside it:
  // the one source of the part's words and of the texts the core finds keys in, so both read the
  // same.
  var seen = [];
  // Whatever a line of words cannot run on through: a field, a picture or a line break.
  function breaks(node) {
    var tag = node.tagName.toLowerCase();
    return typed(node) || tag === 'svg' || (VOID.has(tag) && tag !== 'wbr');
  }
  // The HTML of a part, putting each text it holds, and null at each break, in texts.
  function html(root, texts) {
    var out = [];
    var size = 0;
    function put(text) { out.push(text); size += text.length; }
    function walk(node, depth) {
      if (size > budget.html) return;
      if (node.nodeType === 3) {
        var words = node.data.replace(/\\s+/g, ' ');
        texts.push(node);
        if (words.trim()) put(words.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
        return;
      }
      if (node.nodeType !== 1) return;
      var tag = node.tagName.toLowerCase();
      if (SKIP.has(tag)) return;
      put('<' + tag + attrs(node) + '>');
      if (breaks(node)) texts.push(null);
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
  function inline(node) {
    var shown = (node.ownerDocument.defaultView || window).getComputedStyle(node).display;
    return shown === 'inline' || shown === 'contents';
  }
  function lineOf(node) {
    var holder = node.parentNode && node.parentNode.nodeType === 11 ? node.parentNode.host : node.parentElement;
    while (holder && inline(holder)) holder = parentOf(holder);
    return holder;
  }
  function collapsed(node) { return node.data.replace(/\\s+/g, ' '); }
  // The texts a part's HTML holds: the pick's own, or those of a part its name is read from.
  function textsOf(root) {
    if (root === el) return seen;
    var texts = [];
    html(root, texts);
    return texts;
  }
  // A part's words as the page lays them out, from the texts its HTML holds; the core cuts the
  // pick's to their budget once it has hidden the keys in them.
  function text(root) {
    if (typed(root)) return '';
    var texts = textsOf(root);
    var out = '';
    var line = null;
    texts.forEach(function (node) {
      if (!node) { line = null; return; }
      var holder = lineOf(node);
      out += (holder === line ? '' : ' ') + node.data;
      line = holder;
    });
    return cut(out.replace(/\\s+/g, ' ').trim(), budget.html + 1);
  }
  var LINE = 1024;
  // The texts of one line holder's own lines in order, with null wherever the line breaks: at
  // a field, a picture, a line break, or an element laid out as a box or a block of its own.
  function lineTexts(holder) {
    var out = [];
    function walk(node) {
      if (out.length > 4000) return;
      if (node.nodeType === 3) { out.push(node); return; }
      if (node.nodeType !== 1 || SKIP.has(node.tagName.toLowerCase())) return;
      if (node !== holder && (breaks(node) || !inline(node))) { out.push(null); return; }
      for (var i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i]);
    }
    walk(holder);
    return out;
  }
  // The texts of the part's line just before and after its words, each as the page draws it, a
  // long one cut to its words nearest the part, where a key the part shows a piece of goes on.
  function around(root) {
    var own = textsOf(root).filter(function (node) { return node && node.data.trim(); });
    var first = own[0];
    var last = own[own.length - 1];
    if (!first || !last || typed(root)) return { before: [], after: [] };
    var before = [];
    var reach = 0;
    var line = lineTexts(lineOf(first) || doc.body);
    // A space at either end of the part's words ends any key there.
    for (var i = line.indexOf(first) - 1; i >= 0 && line[i] && reach < LINE && !/^\\s/.test(first.data); i--) {
      var words = collapsed(line[i]);
      before.unshift(words.length > LINE ? words.slice(-LINE) : words);
      reach += line[i].data.length;
    }
    var after = [];
    reach = 0;
    if (lineOf(last) !== lineOf(first)) line = lineTexts(lineOf(last) || doc.body);
    var at = line.indexOf(last);
    for (var j = at + 1; at >= 0 && j < line.length && line[j] && reach < LINE && !/\\s$/.test(last.data); j++) {
      after.push(cut(collapsed(line[j]), LINE));
      reach += line[j].data.length;
    }
    return { before: before, after: after };
  }
  // Each text a part lays out, so the core can tell where one text meets the next.
  function runs(root) {
    if (typed(root)) return [];
    return textsOf(root).filter(function (node) { return node && node.data.trim(); })
      .map(function (node) { return cut(collapsed(node).trim(), LINE); });
  }
  var markup = html(el, seen);
  var styles = {};
  var computed = (doc.defaultView || window).getComputedStyle(el);
  for (var s = 0; s < styleNames.length; s++) {
    var value = computed.getPropertyValue(styleNames[s]);
    if (value) styles[styleNames[s]] = cut(value, budget.style + 1);
  }
  // Its name may be read from what it holds and from elsewhere in the page: what its own or
  // an inner part's aria-labelledby or aria-owns names, and its labels, any of which may hold
  // typed content. A shadow root, which a custom element may keep closed, or more than this
  // reads, leaves the name's source unknown, which counts as typed.
  function sourceTyped(root, depth) {
    if (holdsTyped(root)) return true;
    var inner = root.querySelectorAll('*');
    if (inner.length >= 2000) return true;
    var all = [root].concat(Array.prototype.slice.call(inner));
    for (var i = 0; i < all.length; i++) {
      var part = all[i];
      if (part.shadowRoot || part.tagName.indexOf('-') !== -1) return true;
      var ids = ((part.getAttribute('aria-labelledby') || '') + ' ' + (part.getAttribute('aria-owns') || ''))
        .split(/\\s+/)
        .filter(Boolean);
      if (ids.length === 0) continue;
      if (depth >= 2 || ids.length > 20) return true;
      var scope = part.getRootNode ? part.getRootNode() : doc;
      for (var j = 0; j < ids.length; j++) {
        var named = scope.getElementById ? scope.getElementById(ids[j]) : null;
        if (named && named !== part && sourceTyped(named, depth + 1)) return true;
      }
    }
    return false;
  }
  // The names it may carry, each from a source known to hold nothing typed: its own label,
  // title, alt or placeholder, or the words of what its aria-labelledby names, of its labels or
  // of itself, where none of those holds a field or a part this read cannot see into. The host
  // keeps the browser's name only when it is one of these, so a name read through a closed
  // shadow root, a control's value or anything else unseen here is left out.
  function said(value) { return String(value || '').replace(/\\s+/g, ' ').trim(); }
  var names = [];
  // Beside each name, every way it was read: null for an attribute's words, or the parts whose
  // words it joins, each with its line and texts, so the core hides a key one of them shows a
  // piece of at its place in the name.
  var ways = [];
  function offer(value, parts) {
    var words = said(value);
    if (!words || secret(words)) return;
    var at = names.indexOf(words);
    if (at === -1) {
      at = names.length;
      names.push(words);
      ways.push([]);
    }
    ways[at].push(parts ? parts.map(function (part) {
      return { text: text(part), around: around(part), runs: runs(part) };
    }) : null);
  }
  function wordsOf(parts) {
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i] || sourceTyped(parts[i], 1)) return '';
      out.push(said(text(parts[i])));
    }
    return out.join(' ');
  }
  function offerWords(parts) { offer(wordsOf(parts), parts); }
  ['aria-label', 'title', 'alt', 'placeholder'].forEach(function (n) { offer(el.getAttribute(n), null); });
  var scope = el.getRootNode ? el.getRootNode() : doc;
  var by = (el.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean);
  if (by.length <= 20) {
    offerWords(by.map(function (id) { return scope.getElementById ? scope.getElementById(id) : null; }));
  }
  offerWords(Array.prototype.slice.call(el.labels || []));
  offerWords([el]);
  return {
    tag: el.tagName.toLowerCase(),
    selector: cut(selectorOf(el), budget.selector + 1),
    path: cut(pathOf(el), budget.path + 1),
    html: markup,
    text: text(el),
    around: around(el),
    runs: runs(el),
    styles: styles,
    names: names.map(function (name) { return cut(name, 240); }),
    ways: ways
  };
}`;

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
  ${HELPERS}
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

type Box = { x: number; y: number; width: number; height: number };
type CallAnswer<T> = {
  result?: { objectId?: string; value?: T; subtype?: string; description?: string };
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
): {
  element: (ask: PageElementQuestion) => Promise<HostPageElement | null>;
  layout: () => Promise<string | null>;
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
    checked = false,
  ): Promise<CallAnswer<T>["result"]> => {
    const answer = await sendTo<CallAnswer<T>>("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: declaration,
      arguments: args.map((value) => ({ value })),
      returnByValue: byValue,
      objectGroup: group,
      silent: true,
      ...(checked ? { throwOnSideEffect: true } : {}),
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

  /**
   * The React read in the page's own world (`REACT`), given up after a short wait: a page whose
   * read the side-effect check stops, or that never answers, gets its pick without the React part.
   */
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
      const found = (
        await call<{
          react?: unknown;
          file?: unknown;
          line?: unknown;
          column?: unknown;
          stack?: unknown;
        }>(group, object.objectId, REACT, ["read"], true, true)
      )?.value;
      if (!found) return {};
      let source = "";
      if (typeof found.file === "string" && found.file && typeof found.line === "number") {
        source = `${sourceFile(found.file)}:${found.line}${typeof found.column === "number" && found.column > 0 ? `:${found.column}` : ""}`;
      } else if (found.stack === true) {
        const error = await call<never>(group, object.objectId, REACT, ["stack"], false, true);
        if (error?.subtype === "error" && typeof error.description === "string")
          source = stackSource(error.description);
      }
      return { react: found.react, source: holdsSecret(source) ? "" : source };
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

  const ask = async (
    asked: PageElementQuestion,
    group: string,
  ): Promise<HostPageElement | null> => {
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
    // The browser's name may come from what was typed into the part, a field inside it, a
    // closed shadow root or a control's value: it is kept only as one of the names the read
    // found in a source that holds nothing typed (`READ`), with the ways that name was read
    // there, so the core hides keys in it from those alone.
    const { names, ways, ...rest } = read;
    const at = Array.isArray(names) ? names.findIndex((each) => each === name) : -1;
    return {
      ref,
      box,
      label: typeof label === "string" ? label : "",
      element: {
        ...rest,
        role,
        name: at >= 0 ? name : "",
        naming: at >= 0 && Array.isArray(ways) ? ways[at] : [],
        box,
        react: react.react,
        source: react.source,
      },
    };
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

  let asks = 0;
  const element = async (asked: PageElementQuestion): Promise<HostPageElement | null> => {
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
  return { element, layout };
}
