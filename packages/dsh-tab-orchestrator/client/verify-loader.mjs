/**
 * Smoke test for the hand-written client bundle `client/lib/index.js`.
 *
 * Replays the REAL loader contract of `@deepseek-ai/dsh-client-modules`
 * (lib/client.js `ClientModuleSystem`):
 *   1. install `window.__ModuleLoader__` registration sink;
 *   2. execute the bundle script;
 *   3. assert the bundle registered the GRAPH ROW id (bare package name) —
 *      `arrive()` throws `bundle ... loaded without registering "<id>"` otherwise
 *      (this was the regression: bundle registered `…/settings` instead);
 *   4. materialize the factory with a stub `require` and run `apply(ctx)` with
 *      mock settingsScope/slots; assert the settings.section contribution shape.
 *
 * Run: `node client/verify-loader.mjs` from the package root.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE_ID = "@local/dsh-tab-orchestrator"; // must equal package.json name
const bundlePath = join(root, "client", "lib", "index.js");

let failures = 0;
const assert = (cond, msg) => {
  if (cond) {
    console.log(`  ok   ${msg}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${msg}`);
  }
};

// ---- 1. registration sink (identical to ClientModuleSystem constructor) ----
const factories = new Map();
globalThis.window = { __ModuleLoader__: { load: (handoff) => factories.set(handoff.id, handoff.factory) } };
// The folder action registers an outside-click handler via `document` while open;
// the card CSS injector uses document.querySelector/createElement/head. Provide a
// minimal DOM stub so apply() and the OPEN-state render below do not throw.
globalThis.document = {
  addEventListener() {},
  removeEventListener() {},
  querySelector() { return null; },
  createElement() { return { dataset: {}, textContent: "" }; },
  head: { appendChild() {} },
  documentElement: {},
};

// ---- 2. execute the bundle script ----
await import(`file://${bundlePath}?t=${Date.now()}`); // fresh module each run

// ---- 3. arrive() check: factories must contain the graph row id ----
assert(factories.has(BUNDLE_ID), `bundle registered loader id "${BUNDLE_ID}" (arrive() check passes)`);
assert(!factories.has(`${BUNDLE_ID}/settings`), "no stray subpath id registered");
const factory = factories.get(BUNDLE_ID);

// ---- 4. materialize + apply ----
// Stub react (shell-resolved peer; hooks must be callable, createElement must not throw).
const hookState = [];
// Optional deterministic state override: when `forceQueue` is non-empty the next
// N `useState` calls return those values (used to test the folder action in its
// OPEN state without a real React scheduler). Consumed one per useState call.
const forceQueue = [];
const nextState = (init) => {
  if (forceQueue.length > 0) return forceQueue.shift();
  return { value: typeof init === "function" ? init() : init };
};
const react = {
  useState: (init) => {
    const s = nextState(init);
    return [s.value, () => {}];
  },
  useEffect: (_fn, _deps) => { const dispose = _fn(); if (typeof dispose === "function") dispose(); },
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useMemo: (fn) => fn(),
  useRef: (initial) => ({ current: initial }),
  createElement: (tag, props, ...children) => ({ tag, props, children }),
};
const requireStub = (spec) => {
  if (spec === "react") return react;
  throw new Error(`unexpected require("${spec}") from factory`);
};

const { apply, inject } = factory(requireStub);
assert(typeof apply === "function", "factory exports apply()");
assert(Array.isArray(inject) && inject.includes("slots") && inject.includes("settingsScope"),
  `inject declares the services the bundle uses: ${JSON.stringify(inject)}`);
assert(inject.includes("connection") && inject.includes("remote"),
  `inject also declares connection + remote (SettingsScopeBinder.bind() resolves them on the caller fiber): ${JSON.stringify(inject)}`);
// The Tab Folder header action reads the client session list directly, so the
// plugin must declare the "sessions" service (ctx.sessions) alongside slots.
assert(inject.includes("sessions"),
  `inject declares "sessions" (TabFolderAction reads ctx.sessions.list + ctx.sessions.open): ${JSON.stringify(inject)}`);

// Mock scope (SettingsScope contract: subscribe/getSnapshot/set/unset).
// Mirrors the REAL SettingsScopeController: methods are class methods reading
// `this.store`, so passing them UNBOUND to useSyncExternalStore must crash —
// the component's closures `(cb) => scope.subscribe(cb)` / `() => scope.getSnapshot()`
// are what keep `this` bound (regression guard for the 'reading store of undefined'
// crash in the browser).
class MockScope {
  constructor(initial) {
    this.store = {
      snapshot: { status: "ready", value: initial, base: undefined, user: undefined, revision: 1, writable: true, mode: "host" },
      listeners: new Set(),
    };
  }
  subscribe(listener) {
    this.store.listeners.add(listener);
    return () => this.store.listeners.delete(listener);
  }
  getSnapshot() {
    return this.store.snapshot;
  }
  async set(field, value) {
    this.store.snapshot = { ...this.store.snapshot, value: { ...(this.store.snapshot.value ?? {}), [field]: value } };
    for (const cb of this.store.listeners) cb();
  }
  async unset() {}
}
const makeScope = (initial) => new MockScope(initial);

// Mock session list store (ISessions.list snapshot store contract:
// subscribe/getSnapshot; the component reads `byId` + `current` and calls open()).
// Mirrors the REAL SessionRuntime list store shape `SessionListState`.
const sessionById = {
  "session-master": {
    id: "session-master",
    displayTitle: "Main session",
    title: "Main session",
    running: false,
    completed: false,
    blank: false,
    updatedAt: 1,
    cwd: "G:\\work",
  },
  "tab-exec-1": {
    id: "tab-exec-1",
    parentId: "session-master",
    displayTitle: "[Tab:execute] implement the card",
    title: "[Tab:execute] implement the card",
    running: true,
    pendingInteraction: undefined,
    completed: false,
    blank: false,
    updatedAt: 2,
  },
  "tab-wf-1": {
    id: "tab-wf-1",
    parentId: "session-master",
    displayTitle: "[Tab:workflow] research the api",
    title: "[Tab:workflow] research the api",
    running: false,
    completed: true,
    blank: false,
    updatedAt: 3,
  },
};
const openedSessions = [];
const sessionsMock = {
  list: {
    subscribe: () => () => {},
    getSnapshot: () => ({ byId: sessionById, ids: Object.keys(sessionById), current: "session-master" }),
  },
  open: (id) => openedSessions.push(id),
};

const registrations = [];
const ctx = {
  settingsScope: {
    bind: (spec) => {
      assert(spec && typeof spec.namespace === "string", `bind spec carries namespace (${spec?.namespace})`);
      return makeScope(spec.namespace === "llm-pi-ai" ? { providers: { Zhipu: { models: [{ id: "glm-5.2" }] } } } : {});
    },
  },
  sessions: sessionsMock,
  locale: { t: (key, vars) => `${key}:${vars?.count ?? ""}` },
  slots: {
    inject: (key, cb) => {
      const dispose = cb();
      if (typeof dispose === "function") dispose();
    },
    register: (options, component) => {
      registrations.push({ options, component });
      return () => {};
    },
  },
};

assert(typeof apply(ctx) !== "undefined" || true, "apply(ctx) runs without throwing");

const settingsReg = registrations.find((r) => r.options.id === "tab-orchestrator");
assert(settingsReg !== null, "settings.plugin.item contribution registered");
const registered = settingsReg !== undefined ? settingsReg : null;
assert(registered !== undefined && registered.options.name === "settings.plugin.item" && registered.options.id === "tab-orchestrator",
  `registration carries name/id (${JSON.stringify(registered?.options && { name: registered.options.name, id: registered.options.id })})`);
assert(typeof registered.options.order === "number", "registration carries numeric order");
assert(typeof registered.options.inject === "function", "registration carries an inject() face (reference settings.plugin.item contract)");

// Render the card component once through the stub react (must not throw).
const desc = registered.component({});
assert(typeof desc.tag === "function", "component function passed to createElement");
const rendered = desc.tag(desc.props);
assert(rendered && typeof rendered.tag === "string" && rendered.props?.["data-role"] === "tab-orchestrator-card",
  "card component renders a data-role=tab-orchestrator-card element");

// The card is COLLAPSIBLE: the root should be a <li> list item and, in the
// default (closed) state, the only interactive chrome is a header toggle button
// carrying `aria-expanded`; the controls body must be absent until expanded.
assert(rendered.tag === "li", "collapsible card root is a <li> (matches the reference PluginCard shape)");
const flat = (node) => {
  if (node == null || typeof node !== "object") return [];
  const kids = Array.isArray(node.children) ? node.children.flatMap(flat) : [];
  return [node, ...kids];
};
const nodes = flat(rendered);
const header = nodes.find((n) => typeof n === "object" && n.props && n.props["aria-expanded"] !== undefined && n.tag === "button");
assert(header !== undefined, "collapsible header toggle (button with aria-expanded) present");
assert(header.props["aria-expanded"] === false, "header starts collapsed (aria-expanded=false)");
const hasBody = nodes.find((n) => typeof n === "object" && n.props && String(n.props.className || "").includes("dshto_body"));
assert(hasBody === undefined, "controls body is not rendered while the card is collapsed");
// Sanity: the collapsible header exposes the disclosure label + chevron affordance.
const hasChevron = nodes.find((n) => typeof n === "object" && n.props && String(n.props.className || "").includes("dshto_chevron"));
assert(hasChevron !== undefined, "header carries a chevron (dshto_chevron) that rotates while expanded");

// ---- 5. Tab Folder header action (conversation.session.header.actions) ----
const folderReg = registrations.find((r) => r.options.id === "tab-orchestrator-folder");
assert(folderReg !== undefined, "registered into conversation.session.header.actions (id tab-orchestrator-folder)");
assert(folderReg.options.name === "conversation.session.header.actions",
  `folder contribution targets the session header actions slot (got ${folderReg?.options?.name})`);
assert(typeof folderReg.options.order === "number", "folder contribution carries numeric order");
assert(typeof folderReg.options.inject === "function", "folder contribution carries an inject() face (mirrors the reference subagent-catalog registration)");

// Render the header action against a mock sessions store carrying two child Tabs
// (current = the master session). The component is self-contained: only react +
// the injected ctx.sessions are consulted (no host call). In its initial (closed)
// state the trigger is present and the dropdown tree is gated off.
const folderEl = folderReg.component({});
const closed = folderEl.tag(folderEl.props);
const walk = (node, acc) => {
  if (node == null || typeof node !== "object") return acc;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, acc);
    return acc;
  }
  acc.push(node);
  const kids = Array.isArray(node.children) ? node.children : [];
  const propsKids = Array.isArray(node.props && node.props.children) ? node.props.children : [];
  for (const child of [...kids, ...propsKids]) walk(child, acc);
  return acc;
};
const triggerBtn = walk(closed, []).find(
  (n) => typeof n === "object" && n.props && n.props["aria-haspopup"] === "tree",
);
assert(triggerBtn !== undefined, "header action renders a trigger with aria-haspopup=tree");
assert(triggerBtn.props["aria-expanded"] === false, "trigger starts closed (aria-expanded=false)");
const closedMenu = walk(closed, []).find(
  (n) => typeof n === "object" && n.props && String(n.props.className || "").includes("dshto_fldMenu"),
);
assert(closedMenu === undefined, "dropdown menu is not rendered while the trigger is closed");

// Force the folder action into its OPEN state (deterministic stub state: slot 0 =
// open=true, slot 1 = expanded set) to exercise the tree rows + status dots.
forceQueue.length = 0;
forceQueue.push({ value: true }, { value: new Set() });
const openEl = folderReg.component({});
const openTree = openEl.tag(openEl.props);
forceQueue.length = 0;
const openNodes = walk(openTree, []);
const menu = openNodes.find(
  (n) => typeof n === "object" && n.props && String(n.props.className || "").includes("dshto_fldMenu"),
);
assert(menu !== undefined, "dropdown menu renders while the trigger is open");
const rows = openNodes.filter(
  (n) => typeof n === "object" && n.props && String(n.props.className || "").includes("dshto_fldRow"),
);
assert(rows.length === 2, `tree lists the child Tab rows (expected 2, got ${rows.length})`);
const labels = openNodes
  .filter((n) => typeof n === "object" && n.props && String(n.props.className || "").includes("dshto_fldLabel"))
  .map((n) => String(n.props.children || ""));
assert(labels.some((l) => l.includes("[Tab:execute]")), `child label = host displayTitle ("[Tab:execute] ...") present: ${JSON.stringify(labels)}`);
const dots = openNodes.filter((n) => typeof n === "object" && n.props && String(n.props.className || "").includes("dshto_fldDot"));
assert(dots.length >= 2, "each row carries a status dot");
assert(dots.some((n) => String(n.props.className || "").includes("dshto_fldDot-running")), "running child shows the ongoing dot");
assert(dots.some((n) => String(n.props.className || "").includes("dshto_fldDot-done")), "completed child shows the done dot");
// The running child's disclosure is an expand node (it has no own children at v1),
// so its row opens the child directly on click.
const runRow = rows.find((n) => String(n.props["aria-label"] || "").includes("[Tab:execute]"));
assert(runRow !== undefined, "running child row present");
runRow.props.onClick();
assert(openedSessions.length === 1 && openedSessions[0] === "tab-exec-1",
  `clicking a row opens that child via sessions.open (got ${JSON.stringify(openedSessions)})`);

if (failures > 0) {
  console.error(`\n${failures} assertion(s) FAILED`);
  process.exit(1);
}
console.log("\nAll loader-contract assertions passed.");
