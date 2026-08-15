/**
 * `role_subagent` — the tool that mirrors pi-subagents-win's `subagent-win` tool,
 * re-expressed over DSH's native `ctx.subagents` + `ctx.jobs` seam.
 *
 * A role agent (searcher/planner/plan-reviewer/implementer/code-reviewer/consultant)
 * is resolved to its system prompt (agents/*.md body) and configured default model,
 * then dispatched through `ctx.subagents.start("spawn", ...)`. Per-call `model`
 * override and a retryable-failure fallback chain are applied on top.
 */

import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolRunContext } from "@deepseek-ai/dsh-tools";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { AgentOptions } from "@deepseek-ai/dsh-agent";
import type { SubagentStartRequest } from "@deepseek-ai/dsh-subagent";
import { classifyModelFailure, isRetryableModelFailure, formatFailureForMainAgent } from "./classify.js";
import { recordProvenance } from "./provenance.js";
import { isExternalCliModel, parseExternalCliModel, runExternalCli } from "./external-cli.js";
import type { LiveSettings } from "./settings.js";

export interface RoleTaskInput {
  agent?: string;
  task: string;
  model?: string;
  systemPrompt?: string;
}

export interface RoleRunResult {
  status: "completed" | "failed" | "cancelled";
  output: string;
  model?: string;
  agent?: string;
  error?: string;
  triedModels?: string[];
}

/** Build the child's prompt: role system prompt (or override) + the task. */
function composePrompt(roleBody: string | undefined, task: string, systemPrompt?: string): string {
  const sys = systemPrompt ?? roleBody ?? "";
  return (sys ? sys.trimEnd() + "\n\n" : "") + "Task: " + task;
}

function contentBlocksToString(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    return output
      .map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text ?? "") : String(c ?? "")))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

async function runOne(
  ctx: Context,
  exec: ToolRunContext,
  live: LiveSettings,
  roleBody: string | undefined,
  input: RoleTaskInput,
  roleLabel: string,
): Promise<RoleRunResult> {
  const defs = live.roleConfig();
  const resolvedModel = (input.model && input.model.trim() ? input.model.trim() : defs.models[input.agent ?? ""]) || undefined;

  const candidates = [...new Set<string>(
    [resolvedModel, ...(defs.fallbackModels[input.agent ?? ""] ?? [])].filter((m): m is string => Boolean(m)),
  )];

  const prompt = composePrompt(roleBody, input.task, input.systemPrompt);
  const tried: string[] = [];
  let lastError: string | undefined;

  for (const model of candidates.length ? candidates : [undefined]) {
    const labelStr = model ?? "(harness default)";
    const signal = exec.signal;
    try {
      // External CLI backends (cli:claude/codex/agy/atomcode): independent-account credit;
      // shell out the local CLI. Never choose a model for it.
      if (model && isExternalCliModel(model)) {
        const parsed = parseExternalCliModel(model);
        if (!parsed) throw new Error(`invalid cli ref: ${model}`);
        const ext = await runExternalCli({
          modelRef: parsed.canonical,
          task: input.task,
          systemPrompt: roleBody ?? input.systemPrompt,
          timeoutMs: 60_000,
          signal,
          cwd: process.cwd(),
        });
        tried.push(labelStr);
        if (ext.status === "completed") {
          return { status: "completed", output: ext.output, model, triedModels: tried };
        }
        lastError = ext.error ?? "external cli failed";
        if (isRetryableModelFailure(lastError, model) && tried.length < candidates.length) {
          continue;
        }
        return {
          status: "failed",
          output: ext.output,
          model,
          error: formatFailureForMainAgent(lastError, labelStr, tried),
          triedModels: tried,
        };
      }

      const agentOptions: AgentOptions | undefined = model ? { model } : undefined;
      const req: SubagentStartRequest = {
        parent: exec.agent as Agent,
        prompt: [{ type: "text", text: prompt }],
        signal,
        ...(agentOptions ? { agentOptions } : {}),
      };
      const run = await ctx.subagents.start("spawn", req);
      const result = await run.result;
      await run.dispose().catch(() => void 0);

      const output = contentBlocksToString(result.output);
      tried.push(labelStr);

      if (result.stopReason === "completed") {
        return { status: "completed", output: output.trim(), model, triedModels: tried };
      }
      if (result.stopReason === "aborted") {
        return { status: "cancelled", output: output.trim(), model, triedModels: tried, error: "aborted" };
      }

      const errorText = `${result.stopReason}: ${output.trim().slice(0, 400) || "(no output)"}`;
      lastError = errorText;
      if (isRetryableModelFailure(errorText, model) && tried.length < candidates.length) {
        continue;
      }
      return {
        status: "failed",
        output: output.trim(),
        model,
        error: formatFailureForMainAgent(errorText, labelStr, tried),
        triedModels: tried,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = msg;
      tried.push(labelStr);
      if (isRetryableModelFailure(msg, model) && tried.length < candidates.length) {
        continue;
      }
      return { status: "failed", output: "", error: formatFailureForMainAgent(msg, labelStr, tried), triedModels: tried };
    }
  }

  void roleLabel;
  return {
    status: "failed",
    output: "",
    error: formatFailureForMainAgent(lastError ?? "no model candidate", "(harness default)", tried),
    triedModels: tried,
  };
}

/**
 * Register the `role_subagent` tool. Call from `apply()`.
 */
export function registerRoleSubagentTool(ctx: Context, live: LiveSettings): () => void {
  const roles = live
    .roleConfig()
    .roleNames.map((n) => `\`${n}\``)
    .join(", ");

  return ctx.tools.register(
    defineTool({
      name: "role_subagent",
      description:
        `Delegate a step to a role agent: ${roles}. ` +
        "Single: { agent, task, model?, systemPrompt? }. " +
        "Parallel: { tasks: [{ agent, task, model?, systemPrompt? }], concurrency? }. " +
        "Each role runs its configured default model + fallback chain; `model` is an optional per-call override. " +
        "On a retryable failure the fallback chain is tried; a USAGE_CAP surfaces as [subagent-failure kind=USAGE_CAP] and you should switch the session model rather than retry the same model.",
      parameters: {
        agent: { type: "string", description: "Role name (searcher/planner/plan-reviewer/implementer/code-reviewer/consultant)." },
        task: { type: "string", description: "What to do. Include any handoff/Wiki section refs." },
        model: { type: "string", description: "Optional per-call model override (provider/model)." },
        systemPrompt: { type: "string", description: "Optional extra system prompt instead of the role body." },
        tasks: {
          type: "array",
          description: "Parallel form: list of independent role tasks.",
          items: {
            type: "object",
            additionalProperties: true,
            properties: {
              agent: { type: "string" },
              task: { type: "string", required: true },
              model: { type: "string" },
              systemPrompt: { type: "string" },
            },
          },
        },
        concurrency: { type: "integer", description: "Parallel concurrency cap (default 3)." },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            results: {
              type: "array",
              required: true,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  agent: { type: "string" },
                  status: { type: "string", required: true },
                  output: { type: "string" },
                  model: { type: "string" },
                  error: { type: "string" },
                },
              },
            },
          },
        },
        render: (_args, value) => {
          const results = (value as { results: RoleRunResult[] }).results;
          const ok = results.filter((r) => r.status === "completed").length;
          const lines = results.map((r, i) =>
            `${r.status === "completed" ? "✓" : "✗"} [${r.agent ?? `task-${i + 1}`}]${r.model ? ` (${r.model})` : ""}: ${(r.output || r.error || "(no output)").slice(0, 200)}`,
          );
          return [{ type: "text", text: `role_subagent ${ok}/${results.length} succeeded\n` + lines.join("\n") }];
        },
      },
      async execute(args, exec) {
        const p = args as unknown as {
          agent?: string;
          task?: string;
          model?: string;
          systemPrompt?: string;
          tasks?: RoleTaskInput[];
          concurrency?: number;
        };

        const tasks: RoleTaskInput[] =
          Array.isArray(p.tasks) && p.tasks.length
            ? p.tasks
            : p.task
              ? [{ agent: p.agent, task: p.task, model: p.model, systemPrompt: p.systemPrompt }]
              : [];

        if (tasks.length === 0) throw new Error("role_subagent requires either `agent`+`task` or a non-empty `tasks` array.");

        const concurrency = Math.max(1, Math.min(p.concurrency ?? 3, 50));
        const results: RoleRunResult[] = new Array(tasks.length);
        let next = 0;
        const worker = async () => {
          while (true) {
            const i = next++;
            if (i >= tasks.length) return;
            const t = tasks[i];
            recordProvenance({
              actor: exec.agent?.id ?? "console",
              kind: "subagent",
              targetId: `${t.agent ?? "role"}:${exec.callId}`,
              detail: `task=${String(t.task).slice(0, 80)}`,
            });
            const body = live.roleConfig().bodyFor(t.agent);
            const res = await runOne(ctx, exec, live, body, t, t.agent ?? `task-${i + 1}`);
            results[i] = { ...res, agent: t.agent } as RoleRunResult;
          }
        };
        await Promise.all(Array.from({ length: concurrency }, worker));

        return { results };
      },
      presentCall: (args) => ({
        card: "generic",
        title: "Delegate to role agent",
        kind: "other",
        rawInput: args,
      }),
    }),
  );
}
