/**
 * `spawn_tab` — create one self-contained **full DSH session** (Tab) owned by the
 * initiating session. Mirrors pi-subagents-win's `launch-tabs`, now re-expressed
 * over `ctx.agents.create` (the same primitive `dsh-headless` uses), so a tab is
 * a REAL session whose header has NO `origin:'subagent'` marker — not a tagged
 * subagent child (the `startContinuable` shortcut hardcodes that tag).
 *
 * Each tab:
 *   - is a persisted, resumable full session with a stable session id,
 *   - is linked to the initiating session via `meta.parentSession` (durable
 *     lineage), so it surfaces as the initiating session's child,
 *   - runs its own autonomous agent loop via `agent.followup(...)` +
 *     `agent.whenIdle()`, with per-role default model from live settings,
 *   - receives an initial prompt from the three-mode builder
 *     (workflow/research/execute).
 *
 * A tab ledger record is written first (dispatched), then updated to `attached`
 * with the resolved child session id.
 */

import { randomUUID } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { AgentOptions } from "@deepseek-ai/dsh-agent";
import { SessionId } from "@deepseek-ai/dsh-session";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { buildTabPrompt } from "./modes.js";
import {
  newTabId,
  writeTab,
  patchTab,
  withPhase,
  defaultTabsDir,
  type TabMode,
  type TabDispatchRecord,
} from "./tab-runs.js";
import { recordProvenance } from "./provenance.js";
import type { LiveSettings } from "./settings.js";

export interface SpawnTabInput {
  taskId: string;
  task: string;
  mode?: TabMode;
  model?: string;
  title?: string;
}

export interface SpawnTabResult {
  tabId: string;
  childSessionId?: string;
  mode: TabMode;
  taskId: string;
  error?: string;
}

function normalizeMode(raw?: string): TabMode {
  const m = (raw ?? "").toLowerCase();
  if (m === "research" || m === "execute") return m;
  return "workflow";
}

/** Extract the last assistant text from a session for the ledger `resultSummary`. */
function lastAssistantText(session: unknown): string {
  try {
    const msgs = (session as { deriveMessages?(): Array<{ role?: string; content?: unknown }> } | undefined)?.deriveMessages?.() ?? [];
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
      if (text) return text.slice(0, 400);
    }
    return "";
  } catch {
    return "";
  }
}

/**
 * Derive a short "user language" title for a tab, decided at dispatch time. Uses
 * the user's own task wording when possible (an explicit title is preferred by
 * the caller); otherwise the first sentence of the task text, capped to a short
 * display title. Only falls back to the raw task id when nothing better exists.
 */
function userTitle(taskId: string, task: string): string {
  // A "readable" taskId is a short label with actual words (letters, kebab/spaces),
  // NOT a bare number, task number, or long hex/generated code.
  const readable =
    taskId &&
    taskId.length <= 48 &&
    /[A-Za-z\u4e00-\u9fff]/.test(taskId) &&
    !/[0-9a-fA-F]{8,}[0-9a-fA-F-]*/i.test(taskId);
  if (readable) return taskId;
  // Otherwise surface the first sentence of the user's own task wording.
  const firstLine = task
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (firstLine) {
    const one = firstLine.replace(/^\d+\s*[.、:)]\s*/, "").split(/[。！？.!?\n]/)[0].trim();
    const capped = one.slice(0, 48);
    return capped || taskId;
  }
  return taskId;
}

export function registerSpawnTabTool(ctx: Context, live: LiveSettings): () => void {
  const tabsDir = defaultTabsDir();

  return ctx.tools.register(
    defineTool({
      name: "spawn_tab",
      description:
        "Create one self-contained sub-session (Tab) owned by the current main session, to execute one task " +
        "independently (survives main-session restarts). Each tab runs the three-mode pipeline by default model / " +
        "mode: workflow (search→plan→review→implement→review→Wiki wrap-up), research (deep search + report + Wiki " +
        "theme page, no implementation), or execute (conclusion settled: implement→review→Wiki wrap-up). The tab " +
        "delegates stages to role_subagent and is a leaf — it cannot spawn further tabs. Returns tabId to later " +
        "reclaim; main session keeps working and reclaims when done.",
      parameters: {
        taskId: { type: "string", required: true, description: "Human-readable task identifier in the user's language, e.g. fix-login or the task's short name — not a numeric ID." },
        task: { type: "string", required: true, description: "The task prompt for the tab, including handoff/Wiki refs." },
        mode: { type: "string", required: true, description: "workflow | research | execute." },
        model: { type: "string", description: "Optional default model for the tab session (provider/model)." },
        title: { type: "string", description: "Optional short user-facing label/title in the user's language (used verbatim after the [Tab] prefix). Preferred over letting the task text be summarized." },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            tabId: { type: "string", required: true },
            childSessionId: { type: "string" },
            mode: { type: "string", required: true },
            taskId: { type: "string", required: true },
            error: { type: "string" },
          },
        },
        render: (args, value) => {
          const v = value as SpawnTabResult;
          return [
            {
              type: "text",
              text: v.error
                ? `spawn_tab error: ${v.error}`
                : `spawned tab ${v.tabId} [${v.mode}:${v.taskId}]${v.childSessionId ? ` · session ${v.childSessionId}` : ""}`,
            },
          ];
        },
      },
      async execute(args, exec) {
        const p = args as unknown as SpawnTabInput;
        const taskId = (p.taskId ?? "").trim();
        const task = (p.task ?? "").trim();
        if (!taskId || !task) throw new Error("spawn_tab requires `taskId` and `task`.");
        const mode = normalizeMode(p.mode);
        const resolvedModel = (p.model && p.model.trim() ? p.model.trim() : live.roleConfig().models["implementer"]) || undefined;

        const tabId = newTabId();
        const prompt = buildTabPrompt(taskId, task, mode);
        // Display title with a recognizable `[Tab]` prefix so the session is easy to
        // tell apart wherever it surfaces. The title BODY is the user's own words,
        // decided at dispatch time: an explicit `title`, else the first chunk of the
        // user's task phrasing (falling back to the task id only for task ids that
        // are already human-readable). This keeps the label in the user's language
        // instead of a generated code.
        const rawTitle = p.title?.trim();
        const title = `[Tab:${mode}] ${rawTitle || userTitle(taskId, task)}`;

        const record: TabDispatchRecord = {
          id: tabId,
          version: 1,
          taskId,
          mode,
          title,
          cwd: undefined,
          requestedModel: resolvedModel,
          phase: "dispatched",
          dispatchedAt: new Date().toISOString(),
        };
        writeTab(tabsDir, record);

        try {
          // Resolve provider+model: explicit role model (provider/model or model) wins;
          // otherwise use the harness default selection (same as dsh-headless).
          const agentOptions: AgentOptions = (() => {
            if (resolvedModel) {
              const slash = resolvedModel.indexOf("/");
              if (slash > 0 && slash < resolvedModel.length - 1) {
                return { provider: resolvedModel.slice(0, slash), model: resolvedModel.slice(slash + 1) };
              }
              return { model: resolvedModel };
            }
            try {
              const sel = (ctx.get as (k: string) => { currentSelection(): { provider: string; model: string } } | undefined)("agentDefaultModel")?.currentSelection();
              if (sel?.provider && sel?.model) return { provider: sel.provider, model: sel.model };
            } catch {
              /* fall through to empty agentOptions */
            }
            return {};
          })();

          const sessionId = SessionId(`session-${randomUUID()}`);
          // Create a genuine full session linked to the initiating session.
          const handle = await ctx.agents.create({
            sessionId,
            meta: {
              ...(exec.agent?.session?.header?.cwd ? { cwd: exec.agent.session.header.cwd } : {}),
              ...(exec.agent?.id ? { parentSession: exec.agent.id } : {}),
            },
            agentOptions,
            signal: exec.signal,
          });
          const agent = handle.agent;

          // Pin a recognizable `[Tab]` title on the session itself, so it shows there
          // even outside our custom panel (e.g. the sidebar "未分组" list).
          {
            const titleSvc = (ctx.get as (k: string) => { rename(s: unknown, t: string): unknown } | undefined)("sessionTitle");
            if (titleSvc?.rename) {
              try {
                titleSvc.rename(agent.session, title);
              } catch {
                /* title pinning is best-effort; ignore failures */
              }
            }
          }

          // Attach the new tab to the workspace owning its cwd so it leaves the
          // "未分组" (ungrouped) bucket and groups under the same workspace as the
          // initiating session. Membership is derived from a session whose
          // canonical cwd equals a workspace path, so we resolve the workspace for
          // the tab cwd (if one exists) and attach the tab's session to it.
          const tabCwd = exec.agent?.session?.header?.cwd;
          if (tabCwd) {
            try {
              const reg = ctx.get as (
                k: string,
              ) => { resolveByPath(p: string): Promise<{ attachSession(id: unknown): Promise<void> } | undefined> } | undefined;
              const ws = await reg("workspaceRegistry")?.resolveByPath(tabCwd);
              if (ws) await ws.attachSession(agent.id);
            } catch {
              /* workspace attach is best-effort; an unowned dir just stays ungrouped */
            }
          }

          // Seed the tab's autonomous loop with the built prompt.
          agent.followup(
            createUserMessage({
              content: [{ type: "text", text: prompt }],
              source: { kind: "user" },
            }),
          );

          // Advance the ledger to `completed` when this full-session tab's own loop
          // drains. await whenIdle() resolves when no driver remains scheduled — i.e.
          // the tab finished its work — so we mark it done (the main session's other
          // ledger watchers handle subagent-style tabs; this owned watcher is the
          // reliable path for full sessions).
          void (async () => {
            try {
              await agent.whenIdle();
            } catch {
              /* loop aborted/cancelled — leave the tab as-is */
              return;
            }
            const summary = lastAssistantText(agent.session);
            withPhase(tabsDir, tabId, "completed", (rec) => ({
              resultSummary: summary || rec.resultSummary,
            }));
          })();

          patchTab(tabsDir, tabId, { phase: "attached", sessionId: agent.id });
          recordProvenance({
            actor: exec.agent?.id ?? "console",
            kind: "workflow",
            targetId: tabId,
            detail: `mode=${mode} task=${taskId} ${title}`,
          });

          return { tabId, childSessionId: agent.id, mode, taskId };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          patchTab(tabsDir, tabId, { phase: "launch_failed", error: msg });
          return { tabId, mode, taskId, error: msg };
        }
      },
      presentCall: (args) => ({
        card: "generic",
        title: "Spawn sub-session tab",
        kind: "other",
        rawInput: args as { taskId: string; mode: string },
      }),
    }),
  );
}
