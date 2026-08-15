/**
 * Three-mode tab prompt builder, ported from pi-subagents-win `launch.ts`
 * (modePrefix / workflowDisciplineBlock / buildWorkflowTabPrompt), with the
 * Windows-Terminal/wt bits dropped. In DSH the "read the skill" instruction
 * references the bundled `workflow-orchestrator` skill by name.
 *
 * Each launched tab starts with `根据<mode>进行工作<taskId>` so the child
 * session knows its pipeline, followed by the mandatory discipline block and
 * the original handoff prompt.
 */

export type LaunchMode = "workflow" | "research" | "execute";

export function modePrefix(taskId: string, mode: LaunchMode): string {
  if (mode === "research") return `根据research进行工作${taskId}`;
  if (mode === "execute") return `根据execute进行工作${taskId}`;
  return `根据workflow进行工作${taskId}`;
}

/** Force the workflow contract prefix even if the orchestrator omitted it. */
export function normalizeModePrompt(taskId: string, prompt: string, mode: LaunchMode): string {
  const prefix = modePrefix(taskId, mode);
  const p = prompt.trim();
  return p === prefix || p.startsWith(`${prefix}\n`) || p.startsWith(`${prefix}\r\n`) || p.startsWith(`${prefix} `)
    ? p
    : `${prefix}\n\n${p}`;
}

const SKILL_REF = "read 可用技能中的 `workflow-orchestrator`";

/** Mandatory completion-report line — mirrors pi's tab-finish contract. */
const reportLine =
  "> ⚠️【完成回报 · 强制】全部工作（含 Wiki 收尾 / 研究报告 / 实现审查）完成后，你**必须**调用完成回报工具" +
  "（主会话提供的回报通道）向主会话回报：status=completed + summary（摘要）+ 交付物路径。不回报 = 未完成，主会话会一直等你。**绝不在未回报的情况下直接结束回合。**";

function disciplineBlockFor(taskId: string, mode: LaunchMode): string {
  const task = taskId;
  if (mode === "research") {
    return [
      `> 【工作方式约束 · 强制 · 深度研究】本会话是深度研究任务会话（任务号 ${task}）：只做最大化搜索与研究，不做计划与实现。按 workflow-orchestrator 技能的「深度研究模式（research-only）」执行：`,
      `> 1. 第一步 ${SKILL_REF}，重点读「深度研究模式」；并行 searcher 最大化搜索（Wiki 第一站 → source_paths → 源码验证 → 主动维护主题页）→ 汇总 → 研究报告 → Wiki 收尾。`,
      `> 2. 你是研究项目经理：把主题拆成多个并行 searcher 委派；禁止自己一路搜完；禁止进入 planner/implementer/实现阶段（除非用户明确升级）。`,
      `> 3. 产出：① 研究报告 write 到 plans/YYYYMMDD_research_<topic>.md；② Wiki 主题页维护（仅已验证跨任务主题，改后重建索引）；③ 回复内给出结论摘要。`,
      `> 4. 任务临时发现只进回复或 plans/*_research.md；禁止 task${task}/Item/计划步骤进 Wiki。`,
      reportLine,
    ].join("\n");
  }
  if (mode === "execute") {
    return [
      `> 【工作方式约束 · 强制 · 快速执行】本会话是执行任务会话（任务号 ${task}）：结论/方案已明确，跳过搜索与计划，直接落地实现。按 workflow-orchestrator 技能的「快速执行模式（execute-only）」执行：`,
      `> 1. 第一步 ${SKILL_REF}，重点读「快速执行模式」；implementer 按交接结论/计划实现 → code-reviewer 审查修复 → Wiki 收尾（E3，可结论「无」）。`,
      `> 2. 你是执行项目经理：实现与审查委派给 role_subagent 的 implementer / code-reviewer；禁止自己一路干完；若交接材料缺失/矛盾，先回主会话/向用户确认，不要凭空设计。`,
      `> 3. 先 read 仓库根 AGENTS.md，再 read 交接材料（结论原文 / plans/ 路径 / research 报告 / Wiki 章节清单）。`,
      `> 4. 任务临时发现只进回复或 plans/*_research.md；禁止 task${task}/Item/计划步骤进 Wiki；Wiki 只在长期契约变化时更新并重建索引。`,
      reportLine,
    ].join("\n");
  }
  return [
    `> 【工作方式约束 · 强制】本会话是 workflow 的任务会话（任务号 ${task}），不是一次性实现。按 workflow-orchestrator 技能执行完整工作流：`,
    `> 1. 第一步 ${SKILL_REF}，严格遵循：搜索 → 计划 → 审查 → 实现 → 审查 → Wiki 收尾（阶段 5 强制，可结论「无」）。`,
    `> 2. 你是项目经理：搜索/计划/实现/审查委派给 role_subagent 的 searcher / planner / plan-reviewer / implementer / code-reviewer；禁止自己一路干完，禁止跳过阶段。`,
    `> 3. 先 read 仓库根 AGENTS.md，再按任务号定位交接材料（recentwork.md、plans/、Wiki/ 章节清单）。`,
    `> 4. 任务临时发现只进回复或 plans/*_research.md；禁止 task${task}/Item/计划步骤进 Wiki；Wiki 只更新对应功能/主题页，改后重建索引。`,
    reportLine,
  ].join("\n");
}

/** Compose a workflow/research/execute tab prompt. */
export function buildTabPrompt(taskId: string, prompt: string, mode: LaunchMode): string {
  const pid = taskId.trim();
  const prefix = modePrefix(pid, mode);
  const rest = stripOwnPrefix(prompt, prefix);
  const block = disciplineBlockFor(pid, mode);
  return rest ? `${prefix}\n\n${block}\n\n${rest}` : `${prefix}\n\n${block}`;
}

function stripOwnPrefix(prompt: string, prefix: string): string {
  const p = prompt.trim();
  const candidates = [prefix, `${prefix}\n`, `${prefix}\r\n`, `${prefix} `];
  for (const c of candidates) {
    if (p === c.trim()) return "";
    if (p.startsWith(c)) return p.slice(c.length).replace(/^\s*\r?\n?/, "").trim();
  }
  return p;
}
