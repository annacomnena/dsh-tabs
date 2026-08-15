/**
 * Main-session awareness of tab settlement/reports.
 *
 * DSH natively injects a `subagent-settled` (`form:'notice'`) message into a continuable
 * child's parent whenever the child settles, and a `subagent-report` (`form:'relay'`)
 * message when the child calls `report`. This module subscribes to the parent's inbox
 * and reacts to those messages: it advances the tab ledger by matching `senderSessionId`
 * to the tab's child session, and raises a Windows toast — the pi event-bus / active-report
 * experience, re-homed on DSH's native channel.
 *
 * We also extend `MessageSourceMap` (module-extensible) with `tab-*` kinds we emit
 * ourselves (e.g. when <code>relay_to_tab</code> relays a sibling message), so UIs can
 * tell tab-specific notifications apart.
 */

import type { Context } from "@deepseek-ai/cordis";
// Load the dsh-agent Events augmentation so ctx.on("agent/inbox/inserted", ...) is typed.
import type {} from "@deepseek-ai/dsh-agent";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  defaultTabsDir,
  withPhase,
  listTabs,
  type TabDispatchRecord,
} from "./tab-runs.js";
import { sendWindowsToast } from "./notify.js";
import type { LiveSettings } from "./settings.js";
import type { MessageSource, ContentBlock, UserMessage } from "@deepseek-ai/dsh-llm";

/**
 * Extend DSH's merge-extensible MessageSource vocabulary with tab-specific origin kinds.
 * (DSH already ships `subagent-settled`, `subagent-report`, `coordinator`.)
 */
declare module "@deepseek-ai/dsh-llm" {
  export interface MessageSourceMap {
    /** The main session observed a tab (sub-session) settle — our own richer kind. */
    "tab-state": {
      kind: "tab-state";
      form: "notice";
      summary: string;
      senderSessionId: string;
      tabId: string;
      phase: string;
    };
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Map a settlement/report source back to the tab ledger record by child session id. */
function tabBySessionId(records: TabDispatchRecord[], sessionId?: string): TabDispatchRecord | null {
  if (!sessionId) return null;
  return records.find((r) => r.sessionId === sessionId) ?? null;
}

function textOf(content: ContentBlock[] | undefined): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((c) => c && typeof c === "object" && "text" in c)
    .map((c) => String((c as { text: unknown }).text ?? ""))
    .join("\n")
    .trim();
}

/**
 * Register the main-session inbox + agent-status listeners. Run from `apply()`;
 * returns a disposer. The inbox listener matches `senderSessionId` (the tab's
 * child session) to the ledger for **subagent** tabs (which DSH settles as
 * `subagent-settled` / `subagent-report` inbox messages). Full-session tabs
 * (created via `spawn_tab` → `ctx.agents.create`) never emit those — they run
 * their own loop, so we additionally watch `agent/status`: a transition to
 * `idle` *after* having been `running` marks that session's tab completed.
 */
export function registerTabNotificationListener(
  ctx: Context,
  live: LiveSettings,
): () => void {
  const tabsDir = defaultTabsDir();
  const notifications = () => live.notifications();

  // Session ids of ledger tabs that entered `running` (so their next `idle`, if it
  // is a completion and not the pre-work idle, advances the ledger).
  const everRan = new Set<string>();

  const settleIfTab = (sessionId: string | undefined, summary: string) => {
    const record = tabBySessionId(listTabs(tabsDir), sessionId);
    if (!record) return;
    withPhase(tabsDir, record.id, "completed", (rec) => ({
      resultSummary: summary || rec.resultSummary,
    }));
    if (notifications()) {
      sendWindowsToast({
        title: `Tab 完成 · ${record.id.slice(0, 12)}`,
        body: (summary || `[${record.mode}:${record.taskId}]`).slice(0, 120),
        duration: "long",
      });
    }
  };

  // ---- subagent tabs: settle/report arrive as inbox messages ----
  const onInserted = (payload: { agent: unknown; message: UserMessage }) => {
    const source = payload?.message?.source;
    if (!source) return;
    const kind = (source as { kind?: string }).kind;
    if (kind !== "subagent-settled" && kind !== "subagent-report") return;
    const sender = (source as { senderSessionId?: string }).senderSessionId;
    if (tabBySessionId(listTabs(tabsDir), sender)) {
      settleIfTab(sender, textOf(payload.message.content));
    }
  };

  // ---- full-session tabs: transition `running → idle` signals completion ----
  const onStatus = (payload: { agent: unknown; status: string }) => {
    const id = (payload?.agent as { id?: string } | undefined)?.id;
    if (!id) return;
    if (!tabBySessionId(listTabs(tabsDir), id)) return; // not one of our tabs
    if (payload.status === "running") {
      everRan.add(id);
      return;
    }
    if (payload.status === "idle" && everRan.has(id)) {
      everRan.delete(id);
      const summary = assistantSummary((payload.agent as { session?: unknown }).session);
      settleIfTab(id, summary);
    }
  };

  const disposeInserted = ctx.on("agent/inbox/inserted", onInserted);
  const disposeStatus = ctx.on("agent/status", onStatus);

  return () => {
    try {
      disposeInserted();
      disposeStatus();
    } catch {
      /* ignore */
    }
  };
}

/**
 * Snapshot a short summary from an agent's last assistant text message, so the
 * ledger `resultSummary` is populated on full-session completion.
 */
function assistantSummary(agent: unknown): string {
  try {
    const session = agent as { deriveMessages?(): Array<{ role?: string; content?: unknown }> } | undefined;
    const msgs = session?.deriveMessages?.() ?? [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m?.role !== "assistant") continue;
      const text = Array.isArray(m.content)
        ? (m.content as Array<{ text?: string }>)
            .filter((b) => b && typeof b === "object" && "text" in b)
            .map((b) => String(b.text ?? ""))
            .join("\n")
            .trim()
        : "";
      if (text) return text.slice(0, 300);
    }
    return "";
  } catch {
    return "";
  }
}
