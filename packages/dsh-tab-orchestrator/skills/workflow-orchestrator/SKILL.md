---
name: workflow-orchestrator
description: 使用 role_subagent 编排多步骤工作流（搜索→计划→审查→执行→审查→Wiki 收尾），自动在步骤间传递上下文；也支持深度研究模式（research-only）与快速执行模式（execute-only）。当用户要求执行完整工作流、深度研究或快速执行时使用。你作为项目经理把具体工作委派给角色 agent，自己保持轻量上下文。
---

# Workflow Orchestrator (DSH port)

通过 `role_subagent` 工具编排多步骤工作流。**你是项目经理，把具体工作委派给角色 agent**，不要自己一路干完。

## 知识落盘总原则（强制）

| 内容 | 落点 |
|------|------|
| **主题向、跨任务仍成立的已验证源码事实** | `Wiki/` 正式页：`Concepts/` `Modules/` `Architecture/` `Decisions/` `Workflows/`，`status: current` |
| **任务临时发现 / Item 调研 / 背景拼装** | **你的回复**；过大时 `plans/YYYYMMDD_item<NN>_<topic>_research.md`。**禁止进 Wiki** |
| **实现计划** | `plans/` |
| **任务进度** | `recentwork.md`（仓库有且任务需要时） |

**Wiki 不是任务草稿纸。** 禁止：`Wiki/Explorations/**`、任务号 Wiki 文件、把计划步骤/进度/TODO/未验证猜测写入 Wiki、仅为「给下游看」新建 Wiki 页。

**Wiki 是跨 agent 共享知识源**：searcher 主动维护主题页；你派 planner/implementer/reviewer 时**必须带上 searcher 的「Wiki 章节引用清单」**，要求下游先 `read` 这些章节复用知识。任务临时发现只进回复/`plans/`。

## 上下文感知的任务拆分

各角色模型上下文低于 200K 时：大范围探索拆多个并行 searcher，每个只探索一个模块/目录；各 searcher 在**回复中**返回已验证事实；你汇总后交给 planner。上下文 >= 200K 时可一次探索较大范围，仍建议并行。

## 核心原则

1. **委派，不要亲自执行** —— 搜索、实现、审查交给角色 agent（`role_subagent`）
2. **Wiki 第一站 + 精确交接** —— 搜索用 Wiki 定位 → source_paths 直达代码；**searcher 确认的 `Wiki/path.md#章节` 就是规范交接物**，后续 agent 直接 read，绝不重新猜地址
3. **任务临时发现不进 Wiki** —— 搜索结论走回复或 `plans/*_research.md`；进度走 `recentwork.md`
4. **正式 Wiki 仅主题/功能页** —— 收尾阶段必须对照改动更新**对应功能**正式页；禁止 task/Item 叙事进 Wiki
5. **积极分派搜索** —— 多方向时并行 searcher
6. **主体：委派** —— 用 `role_subagent` 派 `agent`（searcher / planner / plan-reviewer / implementer / code-reviewer / consultant）。**consultant 用途**：用户点名某模型评估/看截图时（如「请glm来评估一下」），用 `agent:"consultant"` + `model:"用户点名的模型"` 覆盖，截图路径写进 task。
7. **前置串行，独立并行** —— 有依赖串行，无依赖并行
8. **模型选择守配置优先** —— 默认走各角色的配置默认 + fallback 链，不主动 override；仅当 fallback 也用尽/用户指定/配置明显不合适才换
9. **硬交接搜索结论 + Wiki 章节透传** —— 派 planner/implementer/reviewer 前，把 searcher 的「已验证事实」原文（每条含代码位置 + Wiki 章节引用 + 校准状态）或 research 路径写入 task；**并显式列出 Wiki 章节引用清单**，要求下游先 `read`。禁止假设子 agent 能看见你的上下文。

## Agent 角色

| 角色 | 用途 |
|------|------|
| `searcher` | Wiki 第一站搜索；主动维护主题页；回复交付「代码位置 + Wiki 章节」结构化事实 + 维护记录 |
| `planner` | 先 read 指定 Wiki 章节 + 搜索结论 → 写 `plans/` |
| `plan-reviewer` | 先 read 指定 Wiki 章节；审查并修订计划 |
| `implementer` | 先 read 指定 Wiki 章节；按计划实现**
| `code-reviewer` | 先 read 指定 Wiki 章节；审查修复 |
| `consultant` | 用户点名模型的咨询/评估（模型用 `model` override） |

## 工作流：完整链路

### 阶段 1：搜索 (Search)

**不要自己搜代码。** 并行 searcher。任务发现写在**回复**里，不进 Wiki。

用 `role_subagent` 的 `tasks:[...]` 并行派 searcher（每项 `agent:"searcher", task:"<按 searcher 角色指令搜索主题 A>"`）。要求每个 searcher 回复含：①「已验证事实」（每条带代码位置 + Wiki 章节引用 + 校准状态）②「Wiki 章节引用清单」③「Wiki 维护记录」。

进入阶段 2 前你来做：

1. 汇总各 searcher「已验证事实」与 research 路径
2. **确认每个改动过 wiki 的 searcher 都已重建索引**；合并「Wiki 章节引用清单」与「Wiki 维护记录」
3. 若有人误写任务向 Wiki：移到 `plans/*_research.md` 或删除任务页

### 阶段 2：制定计划 (Plan)

- **步骤 1 — 汇总（你来做）**：粘贴/提炼搜索结论；列出 research 路径。
- **步骤 2 — planner**：`role_subagent({ agent:"planner", task:"先 read AGENTS.md；先 read 下列 Wiki 章节：<清单>；把已验证事实全文粘贴；write 计划到 plans/<月日_主题>.md" })`
- **步骤 3 — plan-reviewer**：`role_subagent({ agent:"plan-reviewer", task:"审查并修订 plans/<月日_主题>.md，先 read Wiki 章节清单" })`

### 阶段 3：实施

- **implementer**：`role_subagent({ agent:"implementer", task:"按 plans/<月日_主题>.md 实现；先 read Wiki 章节清单" })`
- **code-reviewer**：`role_subagent({ agent:"code-reviewer", task:"对照计划审查实现并直接修复；先 read Wiki 章节清单" })`

并行场景：每个 implementer/reviewer 的 task 带**同一计划路径** + 该模块相关搜索要点。

### 阶段 4：最终审查

`role_subagent({ agent:"code-reviewer", task:"全量审查 plans/<xxx>.md 的改动完整性，直接修复" })`

### 阶段 5：Wiki 收尾（强制走一遍；可结论为「无」）

对照改动更新**对应功能/主题**的正式 Wiki 页（可派 `searcher` 或自己改）。规则：

- 只写"现在系统怎样 / 关键路径 / 接口 / 约束"，frontmatter `status: current` + `source_paths`
- **禁止** task/Item 号、计划步骤、进度、TODO
- 能 `edit` 进现有页当章节就**不新建**；确无归属且形成新跨任务主题才新建**主题命名**页
- 改完重建索引

**验收清单（进入结束前）**：

- [ ] 每个有长期契约变化的功能已落到功能页而非任务页
- [ ] 全文检索无新建 `task`/`itemNN`/`#NN` Wiki 文件
- [ ] 已重建 Wiki 索引
- [ ] `recentwork.md`（如有）一行摘要
- [ ] 若无持久契约变化 → 明确写「Wiki 更新：无」

## 工作流：深度研究模式（research-only）

适用：用户要求「深度研究 / 摸底某主题」只要结论不要实现。不做 planner / plan-reviewer / implementer / code-reviewer。

- **R1**：把主题按模块/目录拆多个**并行 searcher**，每个用阶段 1 模板，reps 含①已验证事实②Wiki 章节引用清单③Wiki 维护记录；结论过大写 `plans/YYYYMMDD_research_<topic>_partN.md`
- **R2**：你合并各 searcher 结论 → `write plans/YYYYMMDD_research_<topic>.md` 研究报告（目标/范围/事实表/架构现状/风险/可选建议，建议明确标注非事实）
- **R3**：Wiki 收尾（同阶段 5）；无变化 → 「Wiki 更新：无」

若研究过程中发现必须实现 → 回主会说明，由用户决定是否升级为完整链路。

## 工作流：快速执行模式（execute-only）

适用：任务已有**明确结论/已确认方案**，只需落地。不做搜索与 planner/plan-reviewer。交接材料缺失/矛盾时先确认，**不要凭空设计或扩大范围**。

- **E1 implementer**：先 read AGENTS.md + 交接材料（结论原文/计划路径/research/Wiki 章节清单），按结论实现
- **E2 code-reviewer**：对照结论审查并直接修复
- **E3 Wiki 收尾**：同阶段 5

## Fallback 与错误处理

- 各角色默认走配置模型 + fallback 链；`model` 覆盖仅当：fallback 用尽 / 用户指定 / 配置明显不合适。
- 失败时工具结果带 `[subagent-failure kind=USAGE_CAP|…]`、`tried_models=…`、`error=…`。
- **kind=USAGE_CAP**（套餐/用量到顶）时：不要用同一模型盲试；切到更高阶/其他 provider 的会话模型；重跑失败步骤时 `model=` 覆盖或更新配置；避开 tried_models。
- 逻辑/测试失败 → 审查或重规划，不换模型掩盖。

## 中断处理

1. 当前 `role_subagent` 返回 cancelled，保留已有输出。
2. 你判断：续跑 / 询问用户 / 终止。
3. 不回滚已完成步骤（含已写 plans/正式 Wiki）。
4. 建议询问：「步骤 N 被中断。重试 / 跳过 / 终止？」

## 快捷入口

- **"完整走一遍：xxx"** → 并行 search（结论在回复）→ planner + plan-reviewer → implement + review → **阶段 5 Wiki 收尾** → 证据齐备才完整收敛
- **"先做个计划：xxx"** → search → `plans/` → plan-reviewer → recentwork
- **"深度研究：xxx"** → research 模式（并行 searcher → 研究报告 → Wiki 收尾）
- **"结论已明确，执行：xxx"** → execute 模式（implementer → code-reviewer → Wiki 收尾）
- **"请 <模型> 来评估一下 / 看看截图"** → 派 `consultant`，`model` 传用户点名模型，截图路径写进 task
