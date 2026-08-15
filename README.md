# dsh-tabs — porting `pi-subagents-win` to the DeepSeek Harness (DSH)

Research + design for porting the Windows **multi-tab 超长程任务** plugin
[`C:\Users\Annacomnena\pi-packages\subagent-win`](file:///C:/Users/Annacomnena/pi-packages/subagent-win)
to DSH (`@deepseek-ai/dsh`, the harness behind this web GUI).

## Focus (corrected)

pi 插件的**本质是「主会话 + 多 Tab 派发 + timeline/changelog/Wiki 文档体系 + 超长程闭环」**：
主会话里讨论数个任务 → 派成多个**从属于主会话的子会话（Tab）**执行 → Tab 内可用 subagent 派阶段 →
`launch-tabs → tab-finish/event-bus → reclaim-tabs` + `set-timer` 推进 → 主会话按 timeline 汇总、继续下一批。
DSH 原生就把 Tab 映射为 `origin:'subagent'` 的子会话，且 web UI 已把它们渲染成**主会话头部的可展开子树**。

## Contents

- **[`docs/CONFIGURATION.md`](docs/CONFIGURATION.md)** — 如何配置（Settings UI 命名空间 / settings.yaml / 命令）：每角色模型可选、`wikiEnabled` 开关、`cli:*` 独立额度。
- **[`docs/ADAPTER-MATRIX.md`](docs/ADAPTER-MATRIX.md)** — 全功能适配表（每个 pi 功能 → DSH 承载机制 → 状态 → 落点）。
- **[`docs/FEATURE-INVENTORY.md`](docs/FEATURE-INVENTORY.md)** — 功能复刻清单（逐项 ✅/🟡/❌ 状态）。
- **[`docs/DESIGN-multitab.md`](docs/DESIGN-multitab.md)** — 最新设计结论：术语映射、子会话(Tab)与模型控制/timer 的实证可行性、自建 vs 原生清单、端到端闭环。
- **[`docs/PORTING-ANALYSIS.md`](docs/PORTING-ANALYSIS.md)** — 逐模块 pi→DSH 映射参考（第一版，按通用 subagent 视角，供对照）。
- **[`docs/CODEGRAPH.md`](docs/CODEGRAPH.md)** — 怎么调用 npm 的 codegraph（CLI/SDK/`serve --mcp` 协议）+ 8 个 `codegraph_*` 工具的 DSH 移植落点。
- **[`packages/dsh-tab-orchestrator/`](packages/dsh-tab-orchestrator/)** — 研究/设计骨架（未安装、未挂载）。

## Feasibility (verified against installed DSH packages)

- **Tab = 子会话** ✅ 原生：`ctx.agents.createAgent(…, meta:{ parentSession, origin:'subagent', … })`；
  前端 `dsh-client-ui-subagent` 原生把 subagent-origin 子会话渲染成主 header 的可展开子树。
- **默认/指定模型** ✅ 原生（`agentOptions.{provider,model,maxTokens}`）；**fallback 到不同模型** ⚠️ 需自建薄层。
- **主会话 timer** ✅ 复用 `dsh-schedule`；**跨会话推给指定 Tab** ✅ 用 `Agent.send/followup` 薄封装。
- **timeline/changelog/Wiki** ✅ 照 pi 模板做（纯仓库文件约定）。
