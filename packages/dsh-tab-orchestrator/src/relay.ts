/**
 * `relay_to_tab` — hub-and-spoke relay. DSH has no sibling→sibling channel; all authority
 * is parent/ancestor-gated. So cross-tab coordination routes through the main session:
 * the main session relays content to a target tab via the native parent→child channel
 * (`ctx.subagents.followup`, source `coordinator`/`relay`). This tool is the parent-side
 * half of that hub; tabs use the native `report` tool as their child→parent half.
 *
 * The relay target is addressed by tab id (resolved from the ledger to its child session)
 * or directly by child session id. Delivery makes it the target tab's next FIFO turn.
 */

import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import {
  defaultTabsDir,
  readTab,
  listTabs,
} from "./tab-runs.js";
import { recordProvenance } from "./provenance.js";

export interface RelayTarget {
  /** Tab id (ledger) OR child session id. Resolved in that order. */
  tabId?: string;
  childSessionId?: string;
}

export interface RelayInput extends RelayTarget {
  content: string;
}

/** Resolve a relay target to its durable child session id. */
export function resolveChildSessionId(
  tabsDir: string,
  tabId?: string,
  childSessionId?: string,
): { childId: string; tabId?: string } | null {
  if (childSessionId) return { childId: childSessionId };
  if (tabId) {
    const rec = readTab(tabsDir, tabId);
    if (rec?.sessionId) return { childId: rec.sessionId, tabId: rec.id };
    // Maybe it was addressed by the child session id under the "tabId" arg.
    const bySession = listTabs(tabsDir).find((t) => t.sessionId === tabId);
    if (bySession?.sessionId) return { childId: bySession.sessionId, tabId: bySession.id };
  }
  return null;
}

export function registerRelayTool(ctx: Context): () => void {
  const tabsDir = defaultTabsDir();
  return ctx.tools.register(
    defineTool({
      name: "relay_to_tab",
      description:
        "Relay a message from the main session to one target tab (sub-session). Used for hub-and-spoke " +
        "cross-tab coordination: the main session is the authorized parent, so sibling tabs communicate " +
        "by routing through it. The target tab receives the content as its next turn. " +
        "Args: { content: string, tabId?: string | childSessionId?: string }.",
      parameters: {
        content: { type: "string", required: true, description: "The message to deliver to the target tab." },
        tabId: { type: "string", description: "Ledger tab id (e.g. tab_xxx) of the target." },
        childSessionId: { type: "string", description: "Direct child session id of the target (alternative to tabId)." },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            delivered: { type: "boolean", required: true },
            childSessionId: { type: "string" },
            messageId: { type: "string" },
            error: { type: "string" },
          },
        },
        render: (_args, value) => {
          const v = value as { delivered: boolean; childSessionId?: string; error?: string };
          return [
            {
              type: "text",
              text: v.delivered
                ? `relayed to tab session ${v.childSessionId}`
                : `relay failed: ${v.error ?? "unknown"}`,
            },
          ];
        },
      },
      async execute(args, exec) {
        const p = args as unknown as RelayInput;
        const content = (p.content ?? "").trim();
        if (!content) throw new Error("relay_to_tab requires `content`.");
        const resolved = resolveChildSessionId(tabsDir, p.tabId, p.childSessionId);
        if (!resolved) throw new Error("relay_to_tab target not found (no such tabId/childSessionId).");

        try {
          const blocks: ContentBlock[] = [{ type: "text", text: content }];
          const messageId = await ctx.subagents.followup(
            exec.agent as Agent,
            resolved.childId as never,
            blocks,
            {
              source: { kind: "coordinator", form: "relay", senderSessionId: (exec.agent as Agent).id },
              signal: exec.signal,
            },
          );
          recordProvenance({
            actor: exec.agent?.id ?? "console",
            kind: "subagent",
            targetId: resolved.childId,
            detail: `relay ${content.slice(0, 60)}`,
          });
          return { delivered: true, childSessionId: resolved.childId, messageId: String(messageId) };
        } catch (err) {
          return {
            delivered: false,
            childSessionId: resolved.childId,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      },
      presentCall: (args) => ({
        card: "generic",
        title: "Relay to tab",
        kind: "other",
        rawInput: args as { content: string; tabId?: string },
      }),
    }),
  );
}
