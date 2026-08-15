/**
 * Tab status/reclaim tool + commands. `reclaim_tabs` returns an immediate,
 * non-blocking snapshot bucket (never waits, never kills, never fakes completion)
 * — the main session reclaims ready tabs and starts the next batch. `/tabs`
 * lists all tabs for humans; `/launch` hands an orchestration request to the
 * current agent.
 */

import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import {
  defaultTabsDir,
  listTabs,
  bucketTabs,
  type TabBuckets,
} from "./tab-runs.js";

export function registerReclaimTool(ctx: Context): () => void {
  const tabsDir = defaultTabsDir();
  return ctx.tools.register(
    defineTool({
      name: "reclaim_tabs",
      description:
        "Return an immediate snapshot of dispatched tabs (never blocks/waits). Collects completed tab results for " +
        "the next orchestration batch; pending/awaiting-input/failed/orphaned are reported as-is. " +
        "Args: { tabIds?: string[] } to filter, or {} for all.",
      parameters: {
        tabIds: {
          type: "array",
          description: "Optional tab ids to filter; omit for all.",
          items: { type: "string" },
        },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            ready: { type: "array", required: true, items: { type: "json" } },
            pending: { type: "array", required: true, items: { type: "json" } },
            awaitingInput: { type: "array", required: true, items: { type: "json" } },
            failed: { type: "array", required: true, items: { type: "json" } },
            cancelled: { type: "array", required: true, items: { type: "json" } },
            orphaned: { type: "array", required: true, items: { type: "json" } },
          },
        },
        render: (_args, value) => {
          const v = value as unknown as TabBuckets;
          const line = (name: string, arr: unknown[]) => (arr.length ? `${name}[${arr.length}]` : "");
          const parts = [
            line("ready", v.ready),
            line("pending", v.pending),
            line("awaitingInput", v.awaitingInput),
            line("failed", v.failed),
            line("cancelled", v.cancelled),
            line("orphaned", v.orphaned),
          ].filter(Boolean);
          return [{ type: "text", text: `reclaim_tabs: ${parts.join(" ") || "no tabs"}` }];
        },
      },
      async execute(args, _exec) {
        const p = args as unknown as { tabIds?: string[] };
        const tabIds = Array.isArray(p?.tabIds) && p.tabIds.length ? new Set(p.tabIds) : null;
        const all = listTabs(tabsDir).filter((t) => !tabIds || tabIds.has(t.id));
        const b = bucketTabs(all);
        // Serialize records to plain JSON objects so they match the output schema.
        const j = (recs: unknown[]) => recs.map((r) => JSON.parse(JSON.stringify(r)));
        return {
          ready: j(b.ready),
          pending: j(b.pending),
          awaitingInput: j(b.awaitingInput),
          failed: j(b.failed),
          cancelled: j(b.cancelled),
          orphaned: j(b.orphaned),
        };
      },
    }),
  );
}

export function registerTabCommands(ctx: Context): () => void {
  const disposers: Array<() => void> = [];
  const tabsDir = defaultTabsDir();

  disposers.push(
    ctx.commands.register({
      name: "tabs",
      description: "List all dispatched tabs with phase.",
      handler: () => {
        const all = listTabs(tabsDir);
        if (all.length === 0) return { kind: "success", text: "No tabs dispatched." };
        const lines = all.slice(0, 30).map((t) =>
          `${t.id} [${t.mode}:${t.taskId}] ${t.phase}${t.sessionId ? ` · ${t.sessionId}` : ""}${t.resultSummary ? ` · ${t.resultSummary.slice(0, 60)}` : ""}`,
        );
        return { kind: "success", text: `Tabs (${all.length}):\n` + lines.join("\n") };
      },
    }),
  );

  return () => {
    for (const d of disposers) d();
  };
}
