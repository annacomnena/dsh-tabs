/**
 * Provenance ledger, ported from pi-subagents-win `links.ts`.
 *
 * Every dispatch appends one JSONL line to a shared ledger recording "who spawned
 * what", for /provenance (was /links) and orchestration audits. In DSH the identity
 * of an initiator is its Agent (or a summary string) rather than a pi session UUID,
 * but the file-as-bus append design is unchanged and crash-safe.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type ProvenanceKind = "subagent" | "job" | "timer" | "command" | "workflow";

export interface ProvenanceRecord {
  /** Initiator: Agent id, or a human label such as "console". */
  actor: string;
  kind: ProvenanceKind;
  /** The dispatched object id: role+runId, jobId, timerId, etc. */
  targetId: string;
  detail: string;
  at: string;
  pid: number;
}

/** Default ledger root (shares DSH_HOME; falls back to ~/.dsh). */
export function defaultLedgerDir(home = process.env.DSH_HOME ?? ".dsh"): string {
  return join(home, "tab-orchestrator");
}

export function recordProvenance(
  record: Omit<ProvenanceRecord, "at" | "pid">,
  opts?: { dir?: string; at?: string },
): void {
  try {
    const dir = opts?.dir ?? defaultLedgerDir();
    const path = join(dir, "provenance.jsonl");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const line: ProvenanceRecord = {
      ...record,
      at: opts?.at ?? new Date().toISOString(),
      pid: process.pid,
    };
    appendFileSync(path, JSON.stringify(line) + "\n", "utf8");
  } catch {
    /* provenance must never block a dispatch */
  }
}

export function listProvenance(dir = defaultLedgerDir()): ProvenanceRecord[] {
  const path = join(dir, "provenance.jsonl");
  if (!existsSync(path)) return [];
  const out: ProvenanceRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line) as ProvenanceRecord;
      if (rec && typeof rec.actor === "string" && rec.targetId) out.push(rec);
    } catch {
      /* skip bad line */
    }
  }
  return out.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
}
