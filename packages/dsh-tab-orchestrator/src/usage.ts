/**
 * `/today-usage` — a pragmatic daily activity dashboard for the tab system.
 *
 * pi aggregated token usage by parsing plain JSONL session logs. DSH persists sessions
 * as **zstd-compressed** `session.jsonl.zstd`, so a lightweight plugin cannot cheaply scan
 * them for `message.usage`. Instead this command aggregates *our* ledger + provenance for
 * today: tabs dispatched/completed, timers, relays, role dispatches, toasts. Token/cost
 * rollup across all sessions belongs to DSH's `dsh-session-stats` projection (a host-level
 * concern), which we note rather than reimplement.
 */

import type { Context } from "@deepseek-ai/cordis";
import { defaultTabsDir, listTabs } from "./tab-runs.js";
import { listAllTabTimersForReport } from "./tab-timers.js";
import { listProvenance } from "./provenance.js";
import type { LiveSettings } from "./settings.js";

export function registerUsageCommand(ctx: Context, live: LiveSettings): () => void {
  const tabsDir = defaultTabsDir();
  return ctx.commands.register({
    name: "today-usage",
    description: "Daily activity dashboard for the tab system (tabs/timers/relays).",
    handler: () => {
      const day = new Date().toISOString().slice(0, 10);
      const tabs = listTabs(tabsDir).filter((t) => (t.dispatchedAt ?? "").startsWith(day));
      const completed = tabs.filter((t) => t.phase === "completed");
      const failed = tabs.filter((t) => t.phase === "failed" || t.phase === "launch_failed");
      const pending = tabs.filter((t) => t.phase !== "completed" && t.phase !== "failed" && t.phase !== "launch_failed" && t.phase !== "cancelled");

      const prov = listProvenance().filter((p) => p.at.startsWith(day));
      const relays = prov.filter((p) => p.kind === "subagent" && p.detail.startsWith("relay")).length;
      const roleDispatches = prov.filter((p) => p.kind === "subagent" && !p.detail.startsWith("relay")).length;

      let timerCount = 0;
      try {
        timerCount = listAllTabTimersForReport().length;
      } catch {
        /* ignore */
      }

      const line = (k: number, label: string) => `${k} ${label}`;
      const lines = [
        `Today (${day}) — tab-system activity`,
        `- Tabs: dispatched=${tabs.length} · completed=${completed.length} · failed=${failed.length} · pending=${pending.length}`,
        `- Dispatches: role=${roleDispatches} · relay=${relays}`,
        `- Timers on file: ${timerCount}`,
        `- Notifications: ${live.notifications() ? "on" : "off"}`,
      ];
      return { kind: "success", text: lines.join("\n") + "\n\n(Full token/cost rollup across all sessions is served by DSH's session-stats projection, not this plugin.)" };
    },
  });
}
