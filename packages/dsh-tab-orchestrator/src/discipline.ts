/**
 * Model discipline injection — pi's `before_agent_start` guidance, re-homed on DSH.
 *
 * pi stamped a long "subagent-win default config + usage discipline" block into every
 * agent start. On DSH the equivalent is a **skill** the orchestrating (main) session can
 * load, plus a short pointer in the tool descriptions. We register it here as a runtime
 * skill and export the text for embedding elsewhere.
 */

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-skill";
import type { RoleModelConfig } from "./config.js";
import type { LiveSettings } from "./settings.js";

export function buildDisciplineText(defs: RoleModelConfig): string {
  const roleLines = defs.roleNames
    .map((name) => {
      const model = defs.defaultModelFor(name) || "(harness default)";
      const fb = (defs.fallbackModels[name] ?? []).join(", ") || "none";
      return `- ${name}: model=${model} · fallback=[${fb}]`;
    })
    .join("\n");

  return `# tab-orchestrator 使用纪律（可被 role_subagent / spawn_tab 器驱动）

各角色的默认模型（配置值，非某次运行所实际使用的模型）：
${roleLines || "- （未配置角色模型，走 harness 默认）"}

## 派发纪律
- 默认让每个角色跑自己的配置默认 + fallback 链，**不要主动传 model 覆盖**。
- 仅当下列任一成立才传 model 覆盖：(a) 该角色默认 + 全部 fallback 都失败（如整链 USAGE_CAP）；
  (b) 用户明确点名某模型/某角色；(c) 配置模型对本任务明显不合适（上下文太小/能力不匹配）。
- 覆盖时优先用普通 provider/id；不要为换而换。

## 角色
| 角色 | 用途 |
|------|------|
| searcher | Wiki 第一站搜索；主动维护主题页；回复交付「代码位置 + Wiki 章节」事实 |
| planner / plan-reviewer | 制定并审查 plans/ |
| implementer / code-reviewer | 实现与审查 |
| consultant | 用户点名模型的咨询/评估（如「请glm来评估一下」），model 传用户点名的模型，截图路径写进 task |

## 超长程编排（可选能力，非强制）
这是**可选的编排方式**，不是在所有场合都必须遵循的纪律。判断权在你/会话：
- **按需采用**：简单、一次能做完的任务，主会话亲自做即可，开 Tab 反而增加调度开销；只有任务**超长程、会撑爆上下文、或多任务并行**时才值得拆成 Tab。不要一刀切强制拆分。
- **随时可绕过**：spawn_tab / reclaim_tabs / /schedule / set_tab_timer / relay_to_tab 都是**工具**，主会话按需选用，不绑定为固定流程。未采用时其它能力（role_subagent、直接实现）完全照常可用。
- 只有决定走超长程编排时才用下列手法：
  - spawn_tab：把独立任务派成子会话(Tab)，各按 workflow/research/execute 模式跑；Tab 是叶子，不能再开 Tab。
  - /schedule：主会话"调度台"——看全局（按状态分组的 Tab + 定时器）；/schedule --report 写持久 Markdown 进度报告，供主会话跨天恢复后读续。
  - reclaim_tabs / /tabs：回收完成 Tab、编排下一批；绝不把 waiting/缺结果当完成。
  - set_tab_timer / relay_to_tab：跨 Tab 推进与协调走主会话 hub。
  - 完成回报：Tab 用 report（原生）回报主会话；主会话据此推进台账并继续。

## 失败处理
- role_subagent/spawn_tab 失败时若有 [subagent-failure kind=USAGE_CAP]，**不要重试同一模型**，改让主会话换更高阶/不同 provider 模型后用 model 覆盖重试。
- 逻辑/测试失败 → 审查或重规划，不用换模型掩盖。
`;
}

/** Register the discipline as a runtime skill the orchestrating session can load. */
export function registerDisciplineSkill(ctx: Context, live: LiveSettings): (() => void) | undefined {
  try {
    return ctx.skills.register({
      name: "tab-orchestrator-discipline",
      source: "runtime",
      description:
        "tab-orchestrator 使用纪律：各角色默认模型、何时覆盖模型、consultant 规则、Tab 超长程编排与失败处理。",
      content: buildDisciplineText(live.roleConfig()),
      invocation: { modelInvocable: true, userInvocable: true },
    });
  } catch (err) {
    console.error("[tab-orchestrator] failed to register discipline skill:", err);
    return undefined;
  }
}
