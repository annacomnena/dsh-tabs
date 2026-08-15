/**
 * Full toast coverage — pi's `tool_execution_start/end` + goal-complete toasts on DSH.
 *
 * Hooks DSH events:
 *  - `tools/result` → toast when our `role_subagent` / `spawn_tab` tools settle
 *    (single success/failure, parallel ok/total, tab spawned).
 *  - `goal/changed` → toast when a session's goal reaches a `complete` phase.
 *
 * `sendWindowsToast` (PowerShell) already exists; this file just wires the triggers.
 */

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-goal";
import { sendWindowsToast } from "./notify.js";
import type { LiveSettings } from "./settings.js";

/** Extract the reason text of a settled tool result if possible. */
function resultText(result: unknown): string {
  const r = result as { content?: Array<{ text?: string }>; isError?: boolean } | undefined;
  const content = r?.content;
  if (Array.isArray(content)) {
    const t = content
      .filter((c) => c && typeof c.text === "string")
      .map((c) => c.text as string)
      .join(" ")
      .trim();
    if (t) return t.slice(0, 200);
  }
  return r?.isError ? "(failed)" : "(done)";
}

export function registerToastHooks(ctx: Context, live: LiveSettings): () => void {
  if (live.notifications() === false) return () => void 0;
  const disposers: Array<() => void> = [];

  // 1) Tool settlement toasts for our orchestration tools.
  const onToolResult = (exec: { name?: string }, result: unknown) => {
    const name = exec?.name;
    if (name === "role_subagent") {
      const v = (result as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? "";
      const m = /(\d+)\/(\d+) succeeded/.exec(v);
      if (m) {
        const ok = parseInt(m[1], 10);
        const total = parseInt(m[2], 10);
        sendWindowsToast({
          title: ok === total ? `✅ 角色派发 ${ok}/${total}` : `⚠️ 部分失败 ${ok}/${total}`,
          body: resultText(result),
          duration: ok === total ? "short" : "long",
        });
      } else {
        sendWindowsToast({
          title: /failed|error/i.test(v) ? "❌ 角色派发失败" : "✅ 角色派发完成",
          body: resultText(result),
          duration: /failed|error/i.test(v) ? "long" : "short",
        });
      }
    } else if (name === "spawn_tab") {
      const v = (result as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? "";
      sendWindowsToast({
        title: /error/i.test(v) ? "❌ Tab 派发失败" : "🛠 Tab 已启动",
        body: resultText(result),
        duration: /error/i.test(v) ? "long" : "short",
      });
    }
  };
  disposers.push(ctx.on("tools/result", onToolResult as never));

  // 2) Goal-complete toast (phase reaches 'complete').
  const onGoalChanged = (payload: { change?: { phase?: string; objective?: string } }) => {
    const phase = payload?.change?.phase;
    if (phase === "complete") {
      sendWindowsToast({
        title: "🎯 Goal 已完成",
        body: (payload.change?.objective ?? "所有目标达成").slice(0, 120),
        duration: "long",
      });
    }
  };
  disposers.push(ctx.on("goal/changed", onGoalChanged as never));

  return () => {
    for (const d of disposers) {
      try {
        d();
      } catch {
        /* ignore */
      }
    }
  };
}
