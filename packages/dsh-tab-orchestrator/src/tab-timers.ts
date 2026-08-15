/**
 * Cross-tab timers — the pi `set-timer`-to-`tab` semantics, on DSH.
 *
 * DSH's `dsh-schedule` is session-local (nudges only the session that created the
 * reminder). To auto-advance a *different* tab we push from the owning main session:
 * the main session schedules an in-process timer; on fire it calls
 * `ctx.subagents.followup(parent, childId, content, …)` / `parent.followup(msg)` so the
 * target tab gets the nudge as its next turn (its inbox FIFO already handles "busy →
 * queue").
 *
 * Timer state: a small JSONL ledger (crash-safe, re-armed on restart) + in-process
 * `setTimeout` handles keyed by timer id.
 */

import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolRunContext } from "@deepseek-ai/dsh-tools";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultTabsDir, readTab } from "./tab-runs.js";

export interface TabTimerRecord {
  id: string;
  /** Main-session id that created the timer (authoritative parent for delivery). */
  mainSessionId: string;
  tabId?: string;
  childSessionId: string;
  message: string;
  dueAt: string;
  repeatMs?: number;
  label?: string;
  status: "pending" | "fired" | "cancelled" | "missed";
  createdAt: string;
  firedAt?: string;
}

const MIN_REPEAT_MS = 10_000;
const MAX_PENDING_PER_TARGET = 20;

export function defaultTimersDir(home = process.env.DSH_HOME ?? ".dsh"): string {
  return join(home, "tab-orchestrator", "timers");
}

function newTimerId(): string {
  return `tmr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Public snapshot of on-file timers (for commands). */
export function listAllTabTimersForReport(): TabTimerRecord[] {
  return readAllTimers(defaultTimersDir());
}

function readAllTimers(dir: string): TabTimerRecord[] {
  if (!existsSync(dir)) return [];
  const out: TabTimerRecord[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    try {
      const r = JSON.parse(readFileSync(join(dir, f), "utf8")) as TabTimerRecord;
      if (r && r.id) out.push(r);
    } catch {
      /* skip bad */
    }
  }
  return out.sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? ""));
}

function writeTimer(dir: string, rec: TabTimerRecord): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${rec.id}.json`), JSON.stringify(rec, null, 2) + "\n", "utf8");
}

/** Resolve a timer target to a durable child session id (tabId or childSessionId). */
function resolveTargetChild(tabsDir: string, tabId?: string, childSessionId?: string): string | null {
  if (childSessionId) return childSessionId;
  if (tabId) {
    const rec = readTab(tabsDir, tabId);
    if (rec?.sessionId) return rec.sessionId;
    // The tabId arg may itself be a child session id.
    if (existsSync(tabsDir)) {
      for (const f of readdirSync(tabsDir)) {
        if (!f.endsWith(".json")) continue;
        try {
          const r = JSON.parse(readFileSync(join(tabsDir, f), "utf8")) as { sessionId?: string };
          if (r?.sessionId === tabId) return r.sessionId;
        } catch {
          /* skip */
        }
      }
    }
  }
  return null;
}

export function registerTabTimers(ctx: Context): () => void {
  const timersDir = defaultTimersDir();
  const tabsDir = defaultTabsDir();
  const handles = new Map<string, ReturnType<typeof setTimeout>>();

  /** Deliver a due timer to its target tab, then re-arm repeats. */
  const deliver = async (rec: TabTimerRecord): Promise<void> => {
    try {
      const parent = ctx.agents.get(rec.mainSessionId as never);
      if (!parent) throw new Error("parent agent not live");
      // Push parent→child so the TARGET TAB gets it as its next turn.
      await ctx.subagents.followup(
        parent as Agent,
        rec.childSessionId as never,
        [{ type: "text", text: rec.message }] as ContentBlock[],
        {
          source: { kind: "coordinator", form: "relay", senderSessionId: parent.id },
          signal: AbortSignal.timeout(15000),
        },
      );
      writeTimer(timersDir, { ...rec, status: "fired", firedAt: new Date().toISOString() });
      if (rec.repeatMs && rec.repeatMs >= MIN_REPEAT_MS) {
        const again: TabTimerRecord = { ...rec, status: "pending", dueAt: new Date(Date.now() + rec.repeatMs).toISOString() };
        writeTimer(timersDir, again);
        arm(again);
      }
    } catch {
      writeTimer(timersDir, { ...rec, status: "missed" });
    } finally {
      handles.delete(rec.id);
    }
  };

  const arm = (rec: TabTimerRecord) => {
    if (rec.status !== "pending") return;
    if (handles.has(rec.id)) clearTimeout(handles.get(rec.id));
    const delay = Math.max(0, Date.parse(rec.dueAt) - Date.now());
    const handle = setTimeout(() => void deliver(rec), delay);
    handles.set(rec.id, handle);
  };

  // Re-arm pending timers that survive a restart.
  for (const rec of readAllTimers(timersDir)) {
    if (rec.status === "pending" && Date.parse(rec.dueAt) > Date.now()) arm(rec);
  }

  const disposers: Array<() => void> = [];

  disposers.push(
    ctx.tools.register(
      defineTool({
        name: "set_tab_timer",
        description:
          "Set a timer that, when it expires, auto-pushes `message` to a target tab (sub-session) as its next turn, " +
          "for ultra-long unattended pipelines. Args: { tabId | childSessionId, message, delayMs, repeatMs?, label? }.",
        parameters: {
          tabId: { type: "string", description: "Ledger tab id of the target tab." },
          childSessionId: { type: "string", description: "Child session id of the target tab (alternative)." },
          message: { type: "string", required: true, description: "Message to auto-push to the tab when due." },
          delayMs: { type: "integer", required: true, description: "Delay in milliseconds." },
          repeatMs: { type: "integer", description: "Optional repeat interval in ms (>= 10000)." },
          label: { type: "string", description: "Optional human label." },
        },
        output: {
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              timerId: { type: "string", required: true },
              childSessionId: { type: "string", required: true },
              dueAt: { type: "string", required: true },
              error: { type: "string" },
            },
          },
          render: (_args, value) => {
            const v = value as { timerId: string; childSessionId: string; dueAt: string; error?: string };
            return [{ type: "text", text: v.error ? `set_tab_timer error: ${v.error}` : `timer ${v.timerId} → ${v.childSessionId} @ ${v.dueAt}` }];
          },
        },
        async execute(args, exec) {
          const p = args as unknown as {
            tabId?: string;
            childSessionId?: string;
            message: string;
            delayMs: number;
            repeatMs?: number;
            label?: string;
          };
          const message = (p.message ?? "").trim();
          const delayMs = Number(p.delayMs);
          if (!message) throw new Error("set_tab_timer requires `message`.");
          if (!Number.isFinite(delayMs) || delayMs <= 0) throw new Error("set_tab_timer requires positive `delayMs`.");
          const childSessionId = resolveTargetChild(tabsDir, p.tabId, p.childSessionId);
          if (!childSessionId) throw new Error("set_tab_timer target tab not found.");
          const pending = readAllTimers(timersDir).filter((t) => t.childSessionId === childSessionId && t.status === "pending");
          if (pending.length >= MAX_PENDING_PER_TARGET) throw new Error("too many pending timers for this tab.");

          const rec: TabTimerRecord = {
            id: newTimerId(),
            mainSessionId: (exec.agent as Agent).id,
            tabId: p.tabId,
            childSessionId,
            message,
            dueAt: new Date(Date.now() + delayMs).toISOString(),
            repeatMs: p.repeatMs && p.repeatMs >= MIN_REPEAT_MS ? p.repeatMs : undefined,
            label: p.label?.trim() || undefined,
            status: "pending",
            createdAt: new Date().toISOString(),
          };
          writeTimer(timersDir, rec);
          arm(rec);
          return { timerId: rec.id, childSessionId, dueAt: rec.dueAt };
        },
      }),
    ),
  );

  disposers.push(
    ctx.tools.register(
      defineTool({
        name: "cancel_tab_timer",
        description: "Cancel one pending tab timer by its id.",
        parameters: {
          timerId: { type: "string", required: true, description: "Timer id returned by set_tab_timer." },
        },
        output: {
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              cancelled: { type: "boolean", required: true },
              error: { type: "string" },
            },
          },
          render: (_args, value) => {
            const v = value as { cancelled: boolean; error?: string };
            return [{ type: "text", text: v.cancelled ? "timer cancelled" : `cancel failed: ${v.error ?? "not found"}` }];
          },
        },
        async execute(args, _exec) {
          const p = args as unknown as { timerId: string };
          const id = (p.timerId ?? "").trim();
          if (!id) throw new Error("cancel_tab_timer requires `timerId`.");
          if (handles.has(id)) {
            clearTimeout(handles.get(id));
            handles.delete(id);
          }
          const path = join(timersDir, `${id}.json`);
          if (existsSync(path)) {
            try {
              const rec = JSON.parse(readFileSync(path, "utf8")) as TabTimerRecord;
              writeTimer(timersDir, { ...rec, status: "cancelled" });
              return { cancelled: true };
            } catch {
              /* fall through */
            }
          }
          return { cancelled: false, error: "not found" };
        },
      }),
    ),
  );

  disposers.push(
    ctx.tools.register(
      defineTool({
        name: "list_tab_timers",
        description: "List tab timers. Args: { status?: 'pending'|'fired'|'cancelled'|'missed' } to filter.",
        parameters: {
          status: {
            type: "string",
            enum: ["pending", "fired", "cancelled", "missed"],
            description: "Optional status filter.",
          },
        },
        output: {
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              timers: {
                type: "array",
                required: true,
                items: {
                  type: "object",
                  additionalProperties: true,
                  properties: {},
                },
              },
            },
          },
          render: (_args, value) => {
            const v = value as unknown as { timers: TabTimerRecord[] };
            const lines = v.timers.map((t) => `${t.id} [${t.status}] → ${t.childSessionId.slice(0, 12)} @ ${t.dueAt}: ${(t.message || "").slice(0, 40)}`);
            return [{ type: "text", text: lines.length ? lines.join("\n") : "(no timers)" }];
          },
        },
        async execute(args, _exec) {
          const p = args as unknown as { status?: string };
          const all = readAllTimers(timersDir);
          const filtered = p?.status ? all.filter((t) => t.status === p.status) : all;
          return { timers: filtered.map((t) => JSON.parse(JSON.stringify(t))) };
        },
      }),
    ),
  );

  return () => {
    for (const d of disposers) {
      try {
        d();
      } catch {
        /* ignore */
      }
    }
    for (const h of handles.values()) clearTimeout(h);
    handles.clear();
  };
}
