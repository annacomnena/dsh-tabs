/**
 * @local/dsh-tab-orchestrator — role-agent orchestration for DSH, ported from
 * pi-subagents-win.
 *
 * A Cordis plugin (also a bundle: declares dsh.bundle.patch, so `dsh plugin` mounts
 * it as a profile layer). Registers:
 *   - the `role_subagent` tool (single/parallel role delegation over ctx.subagents,
 *     with per-role model config + retryable-failure fallback chain),
 *   - commands `/role-agents`, `/role-models`, `/provenance`, `/notify`,
 *   - the bundled `workflow-orchestrator` skill,
 * plus provenance recording and Windows toast notifications.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
// Side-effect-free but load the module augmentations that type Context services
// (ctx.tools / ctx.commands / ctx.subagents / ctx.agents / ctx.skills / ctx.jobs).
import type {} from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-commands";
import type {} from "@deepseek-ai/dsh-subagent";
import type {} from "@deepseek-ai/dsh-skill";
import { Config } from "./config.js";
import { registerRoleSubagentTool } from "./dispatch.js";
import { registerCommands } from "./commands.js";
import { registerSpawnTabTool } from "./spawn_tab.js";
import { registerReclaimTool, registerTabCommands } from "./reclaim.js";
import { registerRelayTool } from "./relay.js";
import { registerTabNotificationListener } from "./tab-notify.js";
import { registerTabTimers } from "./tab-timers.js";
import { registerToastHooks } from "./notify-hooks.js";
import { registerDisciplineSkill } from "./discipline.js";
import { registerUsageCommand } from "./usage.js";
import { registerScheduleCommand } from "./schedule.js";
import { registerWikiNavTool } from "./wiki-nav.js";
import { registerCodegraphTools } from "./codegraph.js";
import { registerCodeGraphSkill } from "./codegraph-skill.js";
import { registerCodegraphMcp, registerCodegraphCommand } from "./codegraph-mcp.js";
import { registerSettings } from "./settings.js";
import { sendWindowsToast } from "./notify.js";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import type { ConfigValue } from "./config.js";

export { Config, name, inject };

const name = "tab-orchestrator";
const inject = ["tools", "commands", "subagents", "skills", "agents", "settings", "llm", "sessions"];

/** Settings namespace owned by this plugin (matches settings.ts + config layer). */
const NAMESPACE = "tab-orchestrator";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const PKG_DIR = resolve(__dirname, "..");
const SKILL_DIR = resolve(PKG_DIR, "skills", "workflow-orchestrator");
const SKILL_FILE = resolve(SKILL_DIR, "SKILL.md");

/**
 * Register the bundled workflow-orchestrator skill (PM delegation discipline) so
 * the model can load it when a user asks to run a full workflow.
 */
function registerWorkflowSkill(ctx: Context): (() => void) | undefined {
  if (!existsSync(SKILL_FILE)) {
    console.error("[tab-orchestrator] workflow-orchestrator skill not found:", SKILL_FILE);
    return undefined;
  }
  const content = readFileSync(SKILL_FILE, "utf8");
  // The filesystem-provisioned skill also discovers .md under skills/, so registering
  // the runtime skill is idempotent-friendly via ctx.skills.register (first-wins within
  // runtime contributions in a layer).
  try {
    return ctx.skills.register({
      name: "workflow-orchestrator",
      source: "runtime",
      description:
        "Orchestrate multi-step work with role agents (search→plan→review→implement→review→" +
        "Wiki wrap-up). Use when the user asks for a full workflow, deep research, or quick execution.",
      content,
      invocation: { modelInvocable: true, userInvocable: true },
    });
  } catch (err) {
    console.error("[tab-orchestrator] failed to register skill:", err);
    return undefined;
  }
}

export function apply(ctx: Context, cfg: ConfigValue) {
  const disposers: Array<() => void> = [];

  // Live settings (per-role models + wikiEnabled toggle) surfaced in the web
  // Settings UI. Tools read current values at dispatch time.
  const { live, disposer: settingsDisposer } = registerSettings(ctx, cfg);
  disposers.push(settingsDisposer);

  // Expose the `tab-orchestrator` settings namespace to the configuration
  // client. The DSH settings seam serves a namespace to the browser only when it
  // is *exposed* (see dsh-host-apiproxy exposedNamespaces()): namespaces on the
  // platform allowlists, or a namespace owned by a configurable LLM provider.
  // Third-party namespaces are not exposed by default — that is the platform's
  // read/write gate, unrelated to whether the Plugins settings page shows a
  // card. Declaring `tab-orchestrator` as a configurable provider is the official
  // self-registration route: it makes `modelProviderNamespaces()` include our
  // settingsNs, so the browser can both read and write it, without patching the
  // platform allowlists (which upgrades would overwrite). The provider has no
  // real adapter/models; its presence is cosmetic in the Models list.
  try {
    const handle = ctx.llm.registerConfigurableProviders([
      {
        provider: "tab-orchestrator",
        displayName: "Tab Orchestrator (角色 orchestration 设置)",
        settingsNs: NAMESPACE,
        settingsPath: [],
      },
    ]);
    disposers.push(() => handle.replace([]));
  } catch (err) {
    console.error("[tab-orchestrator] registerConfigurableProviders failed:", err instanceof Error ? err.message : err);
  }

  // Role delegation + orchestration tools (read live role models).
  disposers.push(registerRoleSubagentTool(ctx, live));
  disposers.push(registerSpawnTabTool(ctx, live));
  disposers.push(registerReclaimTool(ctx));

  // Hub-and-spoke cross-tab relay (main session is the authorized parent).
  disposers.push(registerRelayTool(ctx));

  // Cross-tab auto-advance timers (parent pushes a nudge to a target tab on fire).
  disposers.push(registerTabTimers(ctx));

  // Commands.
  disposers.push(registerCommands(ctx, live));
  disposers.push(registerTabCommands(ctx));
  disposers.push(registerLaunchCommand(ctx));
  disposers.push(registerScheduleCommand(ctx));
  disposers.push(registerUsageCommand(ctx, live));

  // Skill.
  const skillDisposer = registerWorkflowSkill(ctx);
  if (skillDisposer) disposers.push(skillDisposer);

  // Model-discipline skill (pi before_agent_start guidance, re-homed as a loadable skill).
  const disciplineDisposer = registerDisciplineSkill(ctx, live);
  if (disciplineDisposer) disposers.push(disciplineDisposer);

  // Project Wiki navigation tool (honors wikiEnabled toggle).
  disposers.push(registerWikiNavTool(ctx, live));

  // CodeGraph structural codebase tools (honors codegraphEnabled toggle; each tool
  // spawns `codegraph serve --mcp --path <proj>` and calls MCP tools/call).
  disposers.push(registerCodegraphTools(ctx, live));

  // CodeGraph usage guidance (registered only while codegraphEnabled).
  const codegraphSkillDisposer = registerCodeGraphSkill(ctx, live);
  if (codegraphSkillDisposer) disposers.push(codegraphSkillDisposer);

  // Native CodeGraph MCP servers (fixed projects via dsh-mcp-client). Only when
  // configured; DSH owns the child spawn/reconnect/tool-sync. Registered LAST so
  // bare `codegraph_search` stays on the adaptive tools and the native ones
  // surface as mcp__<serverName>__* only.
  disposers.push(registerCodegraphMcp(ctx, cfg));

  // /codegraph status command (adaptive toggle + native servers).
  disposers.push(registerCodegraphCommand(ctx, cfg, live));

  // Main-session awareness of tab settlement/report: advance the tab ledger + toast.
  disposers.push(registerTabNotificationListener(ctx, live));

  // Toast coverage for role/tab tool settlement + goal completion.
  disposers.push(registerToastHooks(ctx, live));

  // Windows toast notifications (toggle via cfg.notifications).
  if (cfg.notifications !== false) {
    // Emit a toast when a tab is spawned. (The live hook into tool events is
    // done at registration; here we keep it minimal and non-surprising.)
    void sendWindowsToast;
  }

  return () => {
    for (const d of disposers) {
      try {
        d();
      } catch {
        /* ignore teardown errors */
      }
    }
  };
}

/**
 * `/launch` — orchestration entry from the web UI. It echoes the user's request
 * to the current session as a prompt to analyze and call spawn_tab (parallel
 * where independent), mirroring pi's /launch. Direct single-tab is also accepted
 * ("--direct <task>" / "-t <title> <task>").
 */
function registerLaunchCommand(ctx: Context): () => void {
  return ctx.commands.register({
    name: "launch",
    description:
      "Orchestrate sub-session tabs: analyze the conversation, then spawn_tab each independent ready task (mode by need).",
    input: { hint: "[--direct <task> | -t <title> <task>] <request>" },
    handler: (invocation) => {
      const raw = invocation.rawInput.trim();
      if (!raw) {
        return {
          kind: "success",
          text:
            "/launch <request> — analyze the conversation, then call spawn_tab once with all independent ready tasks. " +
            "--direct <task> or -t <title> <task> opens a single tab directly.",
        };
      }
      // Delegate to the current agent: deliver as a follow-up so it analyzes and spawns.
      invocation.agent.followup(
        createUserMessage({
          content: [
            {
              type: "text",
              text:
                "这是一个 /launch 编排请求，不要把这句话直接作为子会话任务。请分析当前会话上下文，找出独立且已满足条件的任务，" +
                `对每个调用 spawn_tab（一次调用提交全部以并行开 Tab）。每个 Tab 的 title 要用“用户的语言”写一句简短、可读的标题（沿用用户原话/请求措辞，保持用户使用的中文或英文），不要用 taskId 编号或机读串。用户请求：${raw}`,
            },
          ],
          source: { kind: "plugin", plugin: "tab-orchestrator", form: "instructions" },
        }),
      );
      return { kind: "success", text: "🛠 已交给当前 agent 分析；它将通过 spawn_tab 并行打开子会话（Tab）。" };
    },
  });
}

// The `ctx.tools` / `ctx.commands` / `ctx.subagents` / `ctx.skills` services are typed
// by the peer packages' own `declare module "@deepseek-ai/cordis"` augmentations; nothing
// to redeclare here.

export type { ConfigValue };
export { sendWindowsToast };
