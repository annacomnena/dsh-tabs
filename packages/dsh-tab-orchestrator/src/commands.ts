/**
 * Human slash commands, ported from pi-subagents-win's `/agents`, `/sub-models`,
 * `/links`, `/notify`, re-expressed over DSH's `ctx.commands` + live settings.
 *
 * Command results render directly in the web UI. Per-role models and the wiki toggle
 * live in the `tab-orchestrator` settings namespace (editable in the web Settings UI and
 * via these commands), and are read LIVE — edits take effect without a reload.
 */

import type { Context } from "@deepseek-ai/cordis";
import type { CommandInvocation } from "@deepseek-ai/dsh-commands";
import { listProvenance } from "./provenance.js";
import type { LiveSettings } from "./settings.js";

export function registerCommands(ctx: Context, live: LiveSettings): () => void {
  const disposers: Array<() => void> = [];

  disposers.push(
    ctx.commands.register({
      name: "role-agents",
      description: "List the available role agents and their configured default models.",
      handler: () => {
        const defs = live.roleConfig();
        if (defs.roleNames.length === 0) {
          return { kind: "success", text: "No role agents configured." };
        }
        const lines = defs.roleNames.map((name) => {
          const def = defs.descriptionFor(name);
          const model = defs.defaultModelFor(name) || "(harness default)";
          const fb = (defs.fallbackModels[name] ?? []).join(", ") || "none";
          return `${name.padEnd(14)} model=${model}  fallbacks=${fb}` + (def ? `  — ${def}` : "");
        });
        return { kind: "success", text: lines.join("\n") };
      },
    }),
  );

  disposers.push(
    ctx.commands.register({
      name: "role-models",
      description: "Show/set role model config. Usage: /role-models | /role-models searcher=provider/model | /role-models wiki on|off.",
      input: { hint: "[agent=model | wiki on|off]" },
      handler: async (invocation: CommandInvocation) => {
        const defs = live.roleConfig();
        const raw = invocation.rawInput.trim();

        // wiki toggle
        if (/^wiki\s/i.test(raw)) {
          const val = raw.replace(/^wiki\s*/i, "").trim().toLowerCase();
          if (val !== "on" && val !== "off") {
            return { kind: "error", text: "Usage: /role-models wiki on|off" };
          }
          await live.update({ wikiEnabled: val === "on" });
          return { kind: "success", text: `Wiki document system ${val === "on" ? "enabled" : "disabled"}.` };
        }

        // per-role set: agent=model
        if (raw.includes("=") && !/^=\s*$/.test(raw)) {
          const eq = raw.indexOf("=");
          const agent = raw.slice(0, eq).trim();
          const model = raw.slice(eq + 1).trim();
          if (!agent || !model) return { kind: "error", text: "Usage: /role-models <agent>=<provider/model>" };
          await live.update({ models: { ...live.roleConfig().models, [agent]: model } });
          return { kind: "success", text: `${agent}.model = ${model}` };
        }

        const lines = defs.roleNames.map((name) => {
          const model = defs.defaultModelFor(name) || "(harness default)";
          const fb = (defs.fallbackModels[name] ?? []).join(", ") || "none";
          return `${name.padEnd(14)} model=${model}  fallbacks=${fb}`;
        });
        const catalog = live.modelCatalog();
        const setHints = catalog
          .map((m) => `  /role-models searcher=${m}`)
          .join("\n");
        return {
          kind: "success",
          text:
            `Role models (set: /role-models <agent>=<provider/model>; <agent=也支持=cli:agy 等独立额度 CLI>):\n${lines.join("\n") || "(none)"}` +
            `\n\n可用模型（填任一 provider/model 或 cli:*）:\n${catalog.join("\n") || "(无——请先在 Settings > Models 配置 provider)"}` +
            `\n\n示例:\n${setHints || ""}`,
        };
      },
    }),
  );

  disposers.push(
    ctx.commands.register({
      name: "provenance",
      description: "Show recent dispatch provenance (who spawned what).",
      input: { hint: "[filter]" },
      handler: (invocation: CommandInvocation) => {
        const filter = invocation.rawInput.trim();
        const recs = listProvenance();
        if (recs.length === 0) return { kind: "success", text: "No provenance recorded yet." };
        const filtered = filter
          ? recs.filter((r) => r.actor.includes(filter) || r.kind === filter || r.targetId.includes(filter))
          : recs;
        if (filtered.length === 0) return { kind: "success", text: `No provenance matching "${filter}".` };
        const lines = filtered.slice(0, 20).map((r) =>
          `${r.at.slice(11, 19)} [${r.actor.slice(0, 12)}] ${r.kind} ${r.targetId}: ${r.detail.slice(0, 60)}`,
        );
        return { kind: "success", text: `Provenance (${filtered.length}):\n${lines.join("\n")}` };
      },
    }),
  );

  disposers.push(
    ctx.commands.register({
      name: "notify",
      description: "Toggle Windows toast notifications (/notify on|off).",
      input: { hint: "on|off" },
      handler: async (invocation: CommandInvocation) => {
        const val = invocation.rawInput.trim().toLowerCase();
        if (val === "on" || val === "off") {
          await live.update({ notifications: val === "on" });
          return { kind: "success", text: `Windows toasts ${val === "on" ? "enabled" : "disabled"}.` };
        }
        return { kind: "success", text: `Windows toasts: ${live.notifications() ? "enabled" : "disabled"} · Usage: /notify on|off` };
      },
    }),
  );

  return () => {
    for (const d of disposers) d();
  };
}
