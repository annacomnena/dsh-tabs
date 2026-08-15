/**
 * Tab ledger — the pure, file-based state machine for dispatched sub-session tabs,
 * ported from pi-subagents-win `tab-runs.ts`. Each tab = one "origin:'subagent'"
 * child session owned by the main session.
 *
 * State machine: dispatched → attached → working → waiting → completed/failed/cancelled,
 * plus launch_failed; a "waiting/result-missing" tab is never treated as done.
 * Ledger is pure JSONL-under-a-dir; no daemon, crash-safe appends.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type TabPhase =
  | "dispatched"
  | "launch_failed"
  | "attached"
  | "working"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled"
  | "orphaned";

export type TabMode = "workflow" | "research" | "execute";

export interface TabDispatchRecord {
  id: string; // runId / tabId
  version: number;
  taskId: string;
  mode: TabMode;
  title?: string;
  cwd?: string;
  /** The DSH child session id the tab runs in. */
  sessionId?: string;
  requestedModel?: string;
  phase: TabPhase;
  dispatchedAt: string;
  completedAt?: string;
  resultSummary?: string;
  error?: string;
}

export function defaultTabsDir(home = process.env.DSH_HOME ?? ".dsh"): string {
  return join(home, "tab-orchestrator", "tabs");
}

/** Conservative, collision-resistant tab id: `tab_<ts36>_<rand>`. */
export function newTabId(): string {
  return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function tabPath(dir: string, id: string): string {
  return join(dir, `${id}.json`);
}

export function writeTab(dir: string, rec: TabDispatchRecord): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(tabPath(dir, rec.id), JSON.stringify(rec, null, 2) + "\n", "utf8");
}

export function readTab(dir: string, id: string): TabDispatchRecord | null {
  const p = tabPath(dir, id);
  if (!existsSync(p)) return null;
  try {
    const r = JSON.parse(readFileSync(p, "utf8")) as TabDispatchRecord;
    return r && r.id ? r : null;
  } catch {
    return null;
  }
}

export function patchTab(dir: string, id: string, patch: Partial<TabDispatchRecord>): TabDispatchRecord | null {
  const cur = readTab(dir, id);
  if (!cur) return null;
  const next: TabDispatchRecord = { ...cur, ...patch };
  writeTab(dir, next);
  return next;
}

export function listTabs(dir: string): TabDispatchRecord[] {
  if (!existsSync(dir)) return [];
  const out: TabDispatchRecord[] = [];
  for (const f of readdirSafe(dir)) {
    if (!f.endsWith(".json")) continue;
    const r = readTab(dir, f.slice(0, -5));
    if (r) out.push(r);
  }
  return out.sort((a, b) => (b.dispatchedAt ?? "").localeCompare(a.dispatchedAt ?? ""));
}

function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Transition a tab's phase, guarding the terminal states (a terminal tab is never re-opened). */
export function withPhase(
  dir: string,
  id: string,
  target: TabPhase,
  enrich?: (rec: TabDispatchRecord) => Partial<TabDispatchRecord>,
): TabDispatchRecord | null {
  const cur = readTab(dir, id);
  if (!cur) return null;
  if (isTerminalPhase(cur.phase) && cur.phase !== target) return cur; // frozen
  const patch: Partial<TabDispatchRecord> = { phase: target };
  if (isTerminalPhase(target)) patch.completedAt = new Date().toISOString();
  if (enrich) Object.assign(patch, enrich(cur));
  return patchTab(dir, id, patch);
}

export function isTerminalPhase(phase: TabPhase): boolean {
  return phase === "completed" || phase === "failed" || phase === "cancelled" || phase === "launch_failed";
}

/** Classify tabs into the standard reclaim buckets (never counts waiting/missing as done). */
export interface TabBuckets {
  ready: TabDispatchRecord[]; // completed with a result summary
  pending: TabDispatchRecord[]; // dispatched/attached/working/launch_failed
  awaitingInput: TabDispatchRecord[]; // waiting / result-missing
  failed: TabDispatchRecord[];
  cancelled: TabDispatchRecord[];
  orphaned: TabDispatchRecord[];
}

export function bucketTabs(records: TabDispatchRecord[]): TabBuckets {
  const buckets: TabBuckets = { ready: [], pending: [], awaitingInput: [], failed: [], cancelled: [], orphaned: [] };
  for (const r of records) {
    switch (r.phase) {
      case "completed":
        r.resultSummary ? buckets.ready.push(r) : buckets.awaitingInput.push(r);
        break;
      case "dispatched":
      case "attached":
      case "working":
      case "launch_failed":
        buckets.pending.push(r);
        break;
      case "waiting":
        buckets.awaitingInput.push(r);
        break;
      case "failed":
        buckets.failed.push(r);
        break;
      case "cancelled":
        buckets.cancelled.push(r);
        break;
      case "orphaned":
        buckets.orphaned.push(r);
        break;
      default:
        buckets.pending.push(r);
    }
  }
  return buckets;
}
