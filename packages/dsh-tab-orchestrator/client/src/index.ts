/**
 * Client half of dsh-tab-orchestrator — renders the `tab-orchestrator` settings
 * namespace as a COLLAPSIBLE card in the Settings → Plugins → configurable page
 * (`settings.plugin.item`), matching the reference shape of
 * `@deepseek-ai/dsh-client-ui-settings-plugins` (PluginCard / ConfigurablePluginsTab).
 *
 * The card chrome is a faithful reimplementation of the reference `PluginCard`:
 * - a header toggle button (`aria-expanded`, rotating chevron) showing the card
 *   name + a short description, with an "未保存" pill while staged edits are
 *   pending;
 * - a body (six role `<select>`s + three feature toggles + a Save/Discard footer)
 *   that renders ONLY while expanded;
 * - a readOnly notice when `!writable`;
 * - staged saves — edits are held in local drafts and written to the scope on
 *   **Save**; **Discard** drops them. The reference package keeps `PluginCard`
 *   module-local (only apply/inject are exported), so it cannot be imported at
 *   runtime; we reproduce its look with the same design tokens + behaviors.
 *
 * - `ctx.settingsScope.bind({ namespace })` wires the Host namespace (see
 *   dsh-client-runtime's `SettingsScope`: getSnapshot/subscribe/set/unset).
 * - `ctx.slots.inject("settings.plugin.item", …)` contributes one card that the
 *   Plugins settings section renders inside its "configurable" tab.
 * - The namespace is only *served* to the configuration client because the Host
 *   side declares `tab-orchestrator` as a configurable LLM provider (settingsNs).
 * - Each role offers a `<select>` of readable models (`Provider/Model` from the
 *   Host `llm.models` wire view, else `llm-pi-ai` settings).
 *
 * RUNTIME SOURCE OF TRUTH: this file is the reading copy; the actual bundle is
 * the hand-written single file `client/lib/index.js`. Keep both in sync —
 * behavior changes go into `client/lib/index.js` and are picked up on `dsh web`
 * reload (client-modules re-hashes the bundle).
 */

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Context } from "@deepseek-ai/cordis";
import type {
  SettingsScope,
  SettingsScopeSnapshot,
} from "@deepseek-ai/dsh-client-runtime/client";

const NAMESPACE = "tab-orchestrator";
const MODEL_NS = "llm-pi-ai";
const ROLES = ["searcher", "planner", "plan-reviewer", "implementer", "code-reviewer", "consultant"];

const BOOLS = [
  { field: "wikiEnabled", label: "启用 Wiki 文档系统（wiki_nav）", hint: "吃搜索/Wiki 模型额度，默认关" },
  { field: "notifications", label: "启用 Windows 通知（toast）", hint: "tab 结束/汇报时弹系统通知" },
  { field: "codegraphEnabled", label: "启用 CodeGraph 结构工具", hint: "暴露 codegraph structurally 相关工具" }] as const;

// ---- Card chrome stylesheet (mirror of PluginCard.module.css) ---------------
// The reference @deepseek-ai/dsh-client-ui-settings-plugins package keeps
// `PluginCard` module-local, so it cannot be imported at runtime. We reproduce
// its look with the same design tokens and behaviors.
const CSS_ID = "@local/dsh-tab-orchestrator/TabOrchestratorCard.css";
const CARDF_CSS = [
  ".dshto_card{list-style:none;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);border-radius:12px;transition:border-color .16s,background .16s}",
  ".dshto_card:hover{border-color:var(--dsw-alias-label-dimmed)}",
  ".dshto_card.dshto_cardOpen{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-label-dimmed)}",
  ".dshto_header{appearance:none;width:100%;font:inherit;color:inherit;text-align:left;cursor:pointer;background:0 0;border:0;border-radius:12px;align-items:center;gap:12px;padding:14px 16px;display:flex}",
  ".dshto_header:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}",
  ".dshto_headText{flex-direction:column;flex:1;gap:4px;min-width:0;display:flex}",
  ".dshto_name{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:600;line-height:1.4}",
  ".dshto_description{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1.5}",
  ".dshto_chevron{color:var(--dsw-alias-label-tertiary);flex:none;transition:transform .16s}",
  ".dshto_chevronOpen{transform:rotate(180deg)}",
  ".dshto_pending{white-space:nowrap;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);border-radius:999px;flex:none;padding:1px 8px;font-size:11px;font-weight:500;line-height:17px}",
  ".dshto_body{border-top:1px solid var(--dsw-alias-border-l2);margin:0 16px;padding-bottom:8px;display:flex;flex-direction:column;gap:10px}",
  ".dshto_row{display:flex;align-items:center;gap:8px}",
  ".dshto_rowLabel{width:110px;flex:none;font-size:13px;color:var(--dsw-alias-label-secondary)}",
  ".dshto_select{flex:1;min-width:0;padding:6px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:inherit;font:inherit;font-size:13px}",
  ".dshto_select:disabled{opacity:.5;cursor:default}",
  ".dshto_bool{margin-top:2px}",
  ".dshto_boolLabel{display:flex;align-items:center;gap:8px}",
  ".dshto_boolText{font-size:13px;color:var(--dsw-alias-label-primary)}",
  ".dshto_boolHint{color:var(--dsw-alias-label-tertiary);font-size:12px}",
  ".dshto_readOnly{color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:1.5}",
  ".dshto_footer{border-top:1px solid var(--dsw-alias-border-l2);justify-content:flex-end;align-items:center;gap:8px;padding:12px 0 4px;display:flex}",
  ".dshto_saved{min-width:0;flex:1;margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-success-primary)}",
  ".dshto_failed{min-width:0;flex:1;margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-error)}",
  ".dshto_discard,.dshto_save{appearance:none;font:inherit;cursor:pointer;border:1px solid transparent;border-radius:8px;padding:5px 14px;font-size:13px;line-height:1.5}",
  ".dshto_discard{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);background:0 0}",
  ".dshto_discard:hover:not(:disabled){color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-dimmed)}",
  ".dshto_save{background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-3)}",
  ".dshto_discard:disabled,.dshto_save:disabled{opacity:.4;cursor:default}",
  ".dshto_discard:focus-visible,.dshto_save:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}",
  // ---- Tab folder header action chrome (conversation.session.header.actions) ----
  // A trigger button + absolutely-positioned dropdown tree listing the current
  // session's child Tab sub-sessions. Self-contained glyphs/dots (no coupled
  // primitives import). Styled with the same --dsw-alias-* / --dsw-specific-* /
  // --dsw-shadow-* tokens the reference subagent catalog menu uses.
  ".dshto_fld{position:relative;display:inline-flex}",
  ".dshto_fldTrigger{appearance:none;font:inherit;cursor:pointer;color:var(--dsw-alias-label-tertiary);background:0 0;border:0;border-radius:6px;align-items:center;gap:3px;padding:3px 6px;font-size:12px;line-height:18px;display:inline-flex}",
  ".dshto_fldTrigger:hover,.dshto_fldTrigger:focus-visible{color:var(--dsw-alias-label-secondary)}",
  ".dshto_fldTrigger .dshto_fldChevron{transition:transform .12s}",
  ".dshto_fldOpen .dshto_fldChevron{transform:rotate(180deg)}",
  ".dshto_fldCount{font-weight:600;margin:0 3px}",
  ".dshto_fldMenu{z-index:100;box-sizing:border-box;background:var(--dsw-specific-menu);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);width:340px;max-width:min(400px,100vw - 32px);max-height:min(560px,100vh - 140px);box-shadow:var(--dsw-shadow-lv3);border-radius:12px;flex-direction:column;padding:4px;display:flex;position:absolute;top:calc(100% + 5px);right:0;overflow:auto;outline:none}",
  ".dshto_fldRow{box-sizing:border-box;width:100%;min-height:38px;color:var(--dsw-alias-label-primary);text-align:left;cursor:pointer;background:0 0;border:0;border-radius:8px;outline:none;align-items:center;gap:8px;padding:5px 8px;font-size:13px;line-height:18px;display:flex;position:relative}",
  ".dshto_fldRow:hover,.dshto_fldRow:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}",
  ".dshto_fldSpace,.dshto_fldDisclosure{flex:none;width:14px;height:18px;align-items:center;justify-content:center;display:inline-flex;color:var(--dsw-alias-label-tertiary)}",
  ".dshto_fldDisclosure{appearance:none;background:0 0;border:0;cursor:pointer;padding:0;font-size:10px}",
  ".dshto_fldDisclosure:hover{color:var(--dsw-alias-label-primary)}",
  ".dshto_fldDot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}",
  ".dshto_fldDot-running{background:var(--dsw-alias-state-business-primary)}",
  ".dshto_fldDot-warn{background:var(--dsw-alias-state-warn-primary)}",
  ".dshto_fldDot-done{background:var(--dsw-alias-state-success-primary)}",
  ".dshto_fldLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".dshto_fldMode{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}",
  ".dshto_fldNode{min-width:0;position:relative}",
  ".dshto_fldGroup{padding-left:14px;flex-direction:column;display:flex}",
  ".dshto_fldEmpty{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:18px;padding:8px 12px}",
].join("");

/** Inject the card stylesheet once, mirroring the reference package's inject-on-load behaviour. */
function ensureCardCss(): void {
  if (typeof document === "undefined") return;
  if (document.querySelector(`style[data-plugin-css=${JSON.stringify(CSS_ID)}]`) !== null) return;
  const tag = document.createElement("style");
  tag.dataset.pluginCss = CSS_ID;
  tag.textContent = CARDF_CSS;
  (document.head ?? document.documentElement).appendChild(tag);
}

/** Minimal clsx-like class joiner for the few conditional chrome states. */
function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter((p) => p || p === 0).join(" ");
}

type SectionValue = {
  models?: Record<string, string>;
  fallbackModels?: Record<string, string[]>;
  labels?: Record<string, string>;
  notifications?: boolean;
  wikiEnabled?: boolean;
  codegraphEnabled?: boolean;
};

/** Provider profile shape of the Host `llm-pi-ai` settings namespace. */
type ProviderProfile = { models?: Array<{ id?: string }> };

/** Reference the host `llm.models` wire view (dormant/runtime providers too). */
type HostModels = { result?: { value?: { groups?: Array<{ id?: string; models?: Array<{ id?: string }> }> } } };

function modelsFromHost(res: HostModels): string[] {
  const out: string[] = [];
  for (const g of res?.result?.value?.groups ?? []) {
    const p = g.id;
    if (!p) continue;
    for (const m of g.models ?? []) if (m?.id) out.push(`${p}/${m.id}`);
  }
  return [...new Set(out)];
}

/** Models from the Host `llm-pi-ai` settings namespace (fallback). */
function modelsFromSettings(piAi: unknown): string[] {
  const out: string[] = [];
  const providers = (piAi && typeof piAi === "object" && (piAi as { providers?: Record<string, ProviderProfile> }).providers) ?? {};
  for (const [provider, def] of Object.entries(providers)) {
    for (const m of def?.models ?? []) {
      if (m?.id) out.push(`${provider}/${m.id}`);
    }
  }
  return out;
}

function allRefs(fromSettings: string[], host: string[]): string[] {
  const set = new Set(fromSettings);
  for (const m of host) set.add(m);
  // Independent-credit local CLI backends (never pick a model for them).
  for (const b of ["claude", "codex", "agy", "atomcode"]) set.add(`cli:${b}`);
  return [...set].sort();
}

export function TabOrchestratorCard(props: {
  scope: SettingsScope<SectionValue>;
  modelScope: SettingsScope<{ providers?: Record<string, ProviderProfile> }>;
  api: { llm: { models(args: unknown): Promise<HostModels> } };
}) {
  const { scope, modelScope, api } = props;
  const snapshot = useSyncExternalStore<SettingsScopeSnapshot<SectionValue>>(
    (cb) => scope.subscribe(cb),
    () => scope.getSnapshot(),
  );
  const modelSnapshot = useSyncExternalStore(
    (cb) => modelScope.subscribe(cb),
    () => modelScope.getSnapshot(),
  );
  const value = snapshot.value ?? {};
  const readOnly = !snapshot.writable;

  const [hostModels, setHostModels] = useState<string[]>([]);
  useEffect(() => {
    const models = api?.llm && typeof api.llm.models === "function" ? api.llm.models : undefined;
    if (!models) return;
    Promise.resolve(models.call(api.llm, {}))
      .then((res) => setHostModels(modelsFromHost(res)))
      .catch(() => {});
  }, [api]);
  const models = allRefs(modelsFromSettings(modelSnapshot.value), hostModels);

  const roles = useMemo(() => [...new Set([...ROLES, ...Object.keys(value.models ?? {})])], [value.models]);

  // ---- staged form (CardShell-style: dirty/saving/failed) ----
  const [draftRoles, setDraftRoles] = useState<Record<string, string>>({});
  const [draftBools, setDraftBools] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const dirty = Object.keys(draftRoles).length > 0 || Object.keys(draftBools).length > 0;

  const stageRole = (role: string, model: string) => setDraftRoles((prev) => ({ ...prev, [role]: model }));
  const stageBool = (field: string, value: boolean) => setDraftBools((prev) => ({ ...prev, [field]: value }));
  const discard = () => {
    setDraftRoles({});
    setDraftBools({});
    setFailed(false);
  };

  const stagedRoleFor = (role: string): string => {
    if (Object.prototype.hasOwnProperty.call(draftRoles, role)) return draftRoles[role];
    return value.models?.[role] ?? "";
  };
  const stagedBoolFor = (field: string): boolean => {
    if (Object.prototype.hasOwnProperty.call(draftBools, field)) return draftBools[field];
    return value[field] !== false;
  };

  // ---- collapsible chrome ----
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 1600);
    return () => clearTimeout(t);
  }, [saved]);

  const save = () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    const writes: Array<() => Promise<unknown>> = [];
    if (Object.keys(draftRoles).length > 0) {
      const nextModels = { ...(value.models ?? {}) };
      for (const [role, m] of Object.entries(draftRoles)) {
        if (m) nextModels[role] = m;
        else delete nextModels[role];
      }
      writes.push(() => scope.set("models", nextModels));
    }
    for (const [field, v] of Object.entries(draftBools)) writes.push(() => scope.set(field, v));
    Promise.all(writes.map((w) => Promise.resolve().then(w)))
      .then(() => {
        discard();
        setSaving(false);
        setFailed(false);
        setSaved(true);
      })
      .catch(() => {
        setSaving(false);
        setFailed(true);
      });
  };

  const header = (
    <button
      type="button"
      key="header"
      className="dshto_header"
      aria-expanded={open}
      aria-label={`${open ? "收缩" : "展开"}: Tab Orchestrator`}
      onClick={() => setOpen(!open)}
    >
      <span className="dshto_headText">
        <span className="dshto_name">Tab Orchestrator</span>
        <span className="dshto_description">每个角色的 subagent 默认模型，以及功能开关</span>
      </span>
      {dirty ? <span key="pending" className="dshto_pending">未保存</span> : null}
      <span key="chevron" className={cx("dshto_chevron", open && "dshto_chevronOpen")} style={{ fontSize: 14, lineHeight: 1 }}>
        ▾
      </span>
    </button>
  );

  const roleRows = roles.map((role) => {
    const current = stagedRoleFor(role);
    return (
      <div key={role} className="dshto_row">
        <span className="dshto_rowLabel">{role}</span>
        <select
          className="dshto_select"
          disabled={readOnly}
          value={current}
          onChange={(e) => stageRole(role, e.target.value)}
        >
          <option value="">(harness 默认)</option>
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
    );
  });

  const boolRows = BOOLS.map((b) => (
    <div key={b.field} className="dshto_bool">
      <label className="dshto_boolLabel">
        <input
          type="checkbox"
          disabled={readOnly}
          checked={stagedBoolFor(b.field)}
          onChange={(e) => stageBool(b.field, e.target.checked)}
        />
        <span className="dshto_boolText">{b.label}</span>
        {b.hint ? <span className="dshto_boolHint">— {b.hint}</span> : null}
      </label>
    </div>
  ));

  const status = failed ? (
    <p key="failed" className="dshto_failed" role="status">保存失败，请重试</p>
  ) : saved ? (
    <p key="saved" className="dshto_saved" role="status">已保存</p>
  ) : null;

  const body = (
    <div key="body" className="dshto_body">
      {readOnly ? <p key="ro" className="dshto_readOnly" role="status">当前不可写（内存/只读模式），控件已禁用。</p> : null}
      {roleRows}
      {boolRows}
      <div key="footer" className="dshto_footer">
        {status}
        <button key="discard" type="button" className="dshto_discard" disabled={!dirty || saving} onClick={discard}>
          放弃修改
        </button>
        <button key="save" type="button" className="dshto_save" disabled={!dirty || saving} onClick={save}>
          {saving ? "保存中…" : "保存"}
        </button>
      </div>
    </div>
  );

  // Collapse away a pending saved/flash state once the header closes.
  useEffect(() => {
    if (saved && !open) setSaved(false);
  }, [open, saved]);

  return (
    <li data-role="tab-orchestrator-card" className={cx("dshto_card", open && "dshto_cardOpen")}>
      {header}
      {open ? body : null}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Tab Folder panel — a `conversation.session.header.actions` action on the main
// session. It lists that session's child Tab sub-sessions (spawned by spawn_tab)
// as an expandable/collapsible tree: disclosure triangles, a status dot, and
// `displayTitle` labels. Clicking a row opens the child.
//
// DATA SOURCE (no host call): the client `ctx.sessions` service — a reactive
// snapshot store (`sessions.list`) carrying `{ byId, ids, current }`. The
// plugin's Tabs are full sessions whose `parentId === currentSessionId`; they are
// NOT `origin:'subagent'`, so they never appear in the subagent catalog — this
// panel is exactly why we surface them ourselves. See ACTUAL runtime shape in
// dsh-client-runtime:
//   lib/types/client/contract/sessions.d.ts   -> interface ISessions { list; open(id) }
//   lib/types/client/sessions/service.d.ts    -> interface SessionListState { ids; byId; current }
//                                                + interface SessionSummary { parentId; displayTitle; running; pendingInteraction?; completed?; ... }
// ---------------------------------------------------------------------------

/** Minimal structural slice of `ctx.sessions` used by the Tab Folder panel. */
type SessionsService = {
  list: {
    subscribe(cb: () => void): () => void;
    getSnapshot(): { byId: Record<string, SessionRow>; current?: string };
  };
  open(id: string): void;
};

/** Structural slice of `SessionSummary` (see dsh-client-runtime sessions/service). */
type SessionRow = {
  id: string;
  parentId?: string;
  displayTitle?: string;
  running?: boolean;
  pendingInteraction?: "approval" | "plan-review" | "question";
  completed?: boolean;
};

/** Derive the small status-dot colour class for one child row. */
function tabDotClass(child: SessionRow): string {
  if (child.pendingInteraction) return "dshto_fldDot-warn"; // amber: blocked waiting on the user
  if (child.running) return "dshto_fldDot-running"; // blue/ongoing
  if (child.completed) return "dshto_fldDot-done"; // green: finished
  return ""; // gray idle
}

/**
 * Render the current (main) session's child Tabs. Self-contained: reads
 * `sessions.list` through `useSyncExternalStore` and opens rows through
 * `sessions.open(id)`. Recursion over `parentId` gives nested folder branches,
 * each collapsed by default and expanded on its disclosure click.
 */
export function TabFolderAction({ sessions, locale }: { sessions: SessionsService; locale?: { t?: (k: string, v?: { count?: number }) => string } }) {
  const snap = useSyncExternalStore(
    (cb) => sessions.list.subscribe(cb),
    () => sessions.list.getSnapshot(),
  );
  const byId = snap?.byId ?? {};
  const parentId = snap?.current;

  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const rootRef = useRef<HTMLDivElement | null>(null);

  const childrenOf = (id?: string): SessionRow[] => {
    if (!id) return [];
    return Object.keys(byId)
      .filter((key) => byId[key].parentId === id)
      .map((key) => byId[key]);
  };

  const direct = parentId ? childrenOf(parentId) : [];
  const runningCount = direct.filter((c) => c.running).length;
  const total = direct.length;
  const hasChildren = (row: SessionRow) => childrenOf(row.id).length > 0;

  const closeAll = () => {
    setOpen(false);
    setExpanded(new Set());
  };
  const openChild = (id: string) => {
    sessions.open(id);
    closeAll();
  };

  // Close the menu on an outside pointerdown while it is open.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !(rootRef.current && rootRef.current.contains(event.target as Node))) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  const toggleBranch = (id: string, event?: React.MouseEvent) => {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** Render one row (and, when expanded, its own child rows). */
  const renderRow = (row: SessionRow, level: number) => {
    const own = childrenOf(row.id);
    const branchable = own.length > 0;
    const isExpanded = expanded.has(row.id);
    const dotClass = tabDotClass(row);
    const modeMatch = /^\[([^\]]+)\]\s*/.exec(row.displayTitle ?? "");
    const modeLabel = modeMatch ? modeMatch[1] : "";

    const labelText = row.displayTitle ?? row.id;
    const children: React.ReactNode[] = [
      branchable ? (
        <button
          key="disc"
          type="button"
          tabIndex={-1}
          className="dshto_fldDisclosure"
          aria-label={`${isExpanded ? "收起" : "展开"}: ${labelText}`}
          onClick={(e) => toggleBranch(row.id, e)}
        >
          {isExpanded ? "▾" : "▸"}
        </button>
      ) : (
        <span key="disc" className="dshto_fldSpace" />
      ),
      <span key="dot" className={cx("dshto_fldDot", dotClass)} />,
      <span key="label" className="dshto_fldLabel" title={labelText}>
        {labelText}
      </span>,
      ...(modeLabel ? [<span key="mode" className="dshto_fldMode">{modeLabel}</span>] : []),
    ];

    return (
      <div key="node" className="dshto_fldNode">
        <div
          role="treeitem"
          tabIndex={0}
          aria-level={level}
          aria-label={labelText + (isExpanded ? " 已展开" : "")}
          {...(branchable ? { "aria-expanded": isExpanded } : {})}
          className="dshto_fldRow"
          onClick={() => openChild(row.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              openChild(row.id);
            }
          }}
        >
          {children}
        </div>
        {isExpanded && branchable ? (
          <div key="group" role="group" className="dshto_fldGroup">
            {own.map((c, i) => (
              <React.Fragment key={c.id + "_" + i}>{renderRow(c, level + 1)}</React.Fragment>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  const countLabel =
    total === 0 ? "0 tabs" : runningCount === total ? `${total} tabs` : `${runningCount}✦/${total} tabs`;
  const ariaLabel =
    locale && typeof locale.t === "function" ? locale.t("tab-orchestrator.folder.trigger", { count: total }) : countLabel;

  return (
    <div ref={rootRef} className={cx("dshto_fld", open && "dshto_fldOpen")}>
      <button
        type="button"
        className="dshto_fldTrigger"
        aria-haspopup="tree"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen(!open)}
      >
        <span className="dshto_fldCount">🌿</span>
        <span className="dshto_fldCount">{total}</span>
        <span className="dshto_fldChevron">▾</span>
      </button>
      {open ? (
        <div className="dshto_fldMenu" role="tree" aria-label="Tab 子会话">
          {total === 0 ? (
            <div className="dshto_fldEmpty">暂无子 Tab 会话</div>
          ) : (
            direct.map((c, i) => (
              <React.Fragment key={c.id + "_" + i}>{renderRow(c, 1)}</React.Fragment>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

export const name = "tab-orchestrator-client";
export const inject = ["slots", "connection", "remote", "settingsScope", "sessions"];

type ConnCt = Context & {
  connection?: { api?: NonNullable<React.ComponentProps<typeof TabOrchestratorCard>["api"]> };
  sessions?: SessionsService;
  locale?: { t?: (k: string, v?: { count?: number }) => string };
};

export function apply(ctx: Context) {
  ensureCardCss();
  const scope = ctx.settingsScope.bind<SectionValue>({ namespace: NAMESPACE });
  const modelScope = ctx.settingsScope.bind<{ providers?: Record<string, ProviderProfile> }>({ namespace: MODEL_NS });
  const api = (ctx as ConnCt).connection?.api;

  ctx.slots.inject("settings.plugin.item", () =>
    ctx.slots.register(
      {
        name: "settings.plugin.item",
        id: "tab-orchestrator",
        order: 100,
        locale: "@local/dsh-tab-orchestrator",
        // Same inject() face as the shipped plugin cards (@deepseek-ai/
        // dsh-client-ui-settings-plugins): the section renders every list winner,
        // but declaring inject keeps this registration shape identical.
        inject: () => ({}),
      },
      (props: Record<string, unknown>) =>
        React.createElement(TabOrchestratorCard, { scope, modelScope, api, ...props }),
    ),
  );

  // Tab Folder: a session header action listing the current (main) session's
  // child Tab sub-sessions. Mirrors the reference SubagentCatalogAction wiring
  // (`conversation.session.header.actions`, id "tab-orchestrator-folder"). The
  // component is self-contained: it is handed `ctx.sessions` through a closure
  // and reads `sessions.list` directly (no host call).
  ctx.slots.inject("conversation.session.header.actions", () =>
    ctx.slots.register(
      {
        name: "conversation.session.header.actions",
        id: "tab-orchestrator-folder",
        order: 20,
        locale: "@local/dsh-tab-orchestrator",
        inject: () => ({}),
      },
      (props: Record<string, unknown>) =>
        React.createElement(TabFolderAction, {
          sessions: (ctx as ConnCt).sessions,
          locale: (ctx as ConnCt).locale,
          ...props,
        }),
    ),
  );
}
