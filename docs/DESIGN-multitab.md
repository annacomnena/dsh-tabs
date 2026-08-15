# 设计：multi-tab 超长程任务体系 for DSH（v2 — 已按你的纠正重写）

> 前一版 `PORTING-ANALYSIS.md` 误把 pi 插件当 "通用 subagent" 移植。经你纠正后，本版以
> **「主会话 + 多 Tab 派发 + timeline/changelog/Wiki 文档体系 + 超长程」** 为重心重写。
> 本文件是**设计结论**；`PORTING-ANALYSIS.md` 保留作逐模块映射参考。

---

## 0. 一句话

DSH **原生已经具备**你要的骨架：一个主 Agent 可以**从其会话里创建「origin:subagent」的子会话
（= Tab 的映射）**,前端 `dsh-client-ui-subagent` 已经把它们渲染成**挂在主 session 头部、可展开的
子会话树**（子会话不出现在主侧边栏）。timeline/changelog/Wiki 是纯仓库文件约定，照 pi 模板即可。
需要**自建补齐**的只剩：(a) 「派发 + 台账状态机」管理工具与 UI 汇总；(b) 每会话/每 Tab 的
**fallback 到不同模型**层；(c) 「timer 到期推给指定子 Tab」的跨会话推进；然后就能端到端复刻
pi 的 launch-tabs → tab-finish/event-bus → reclaim + set-timer 超长程闭环。

---

## 1. 术语映射（核心）

| pi | DSH | 现状 |
|---|---|---|
| 主会话 | 主 Agent / 主 Session | 原生 |
| **Tab（可见独立 pi 会话）** | **子会话：`origin:'subagent'` 的会话，从属于主 Agent** | **原生支持 + 原生 UI 子树** |
| wt.exe 新终端 | 无对应 —— 不需要，DSH 是一个常驻服务 | 移除该概念 |
| Tab 内再派生 subagent | 子 Tab 通过 `ctx.subagents` 再派子 agent | 原生 |
| `launch-tabs`（写台账 + 派发） | 插件工具 `spawn_tab`：`ctx.agents.createAgent(...)` + 写台账 | 自建 |
| `tab-runs/*.json` 台账状态机 | 插件自建台账（或改用 DSH session 事件做来源） | 自建 |
| `tab-finish` / `reclaim-tabs` / `tab-status` | 子 Tab 的最终回报 / 主侧 `reclaim` / 状态查询 | 自建 |
| `event-bus`（fs.watch 完成唤醒） | DSH session「事件 + job notices」原生；主侧可订阅完成 | 复用+薄封装 |
| `set-timer` 到期推消息 | `dsh-schedule` 对 owner **自己**；跨会话推用 `Agent.send/followup` | timer 复用，**跨会话推进自建** |
| `tab-report`（Tab 主动回报） | `ctx.subagents` 的 `reportFrom` / 子→父回报通道 | 原生存在 |
| `links.jsonl` 溯源 | 插件自建（纯 JSONL） | 自建 |
| timeline / changelog / Wiki | 纯仓库文件 —— **照 pi 模板做** | 零移植 |
| 每 agent 模型配置/fallback | 见 §3 | 部分原生 |

---

## 2. 子会话（Tab）—— 实证结论

已从 `.dsh\profiles\node_modules\@deepseek-ai\` 真实 API 确认：

- **创建**：`ctx.agents.createAgent(ownerCtx, {
    sessionId, meta: { cwd, parentSession: <主sessionId>, origin:'subagent', delegationDepth },
    agentOptions: { provider?, model?, maxTokens? }, setup? }) → Promise<AgentHandle>`
  （`dsh-agent` `CreateAgentOptions`，含 setup 组合期）。主 Agent 在 `setup` 里给它装配角色提示词 / 工具白名单。
- **从属判定**：`ctx.agents.isOwnedBy(childId, mainAgent)` 原生判断 lineage 归属。
- **UI 归属**：`dsh-client-ui-subagent` 已经提供——
  - 主 session **头部**有一个**可懒展开的子树目录**（`subagentsByParent` + session header `hasChildren`），
    按 `{parentSessionId, childSessionId, mode}` 寻址每个子会话；
  - **「subagent-origin」子会话不出现在普通侧边栏**，入口就是主 header 的子目录树；
  - `dsh-session-query` 的 listing 返回**递归 `children` 树**（"Direct children, each carrying its own recursive descendants"）。
  - 即：**你要的"从主 session 看到所有子 Tab 的树"已经是 UI 内建行为**。
- **生命周期**：`AgentHandle.dispose()` = 停 loop + 卸载；`Agent.cancel(cause, {keepInbox})` = 停当前 turn；`agent.status` = idle/running。

> **决定**：「Tab」在 DSH 里就是「从主 Agent 创建的 `origin:'subagent'` 子会话」，并用其原生子目录树做 UI 归属。**无需改前端** —— 你的核心诉求"UI 能从属主 session"原生达成。

### 2.1 子会话 vs 子 Agent —— 概念澄清（你纠正后定稿）

| 概念 | 定义 | DSH 实现 |
|---|---|---|
| **子会话（Tab）** | 完整会话；可再派生子 Agent；**可由一系列不同模型协作**；**不可再派生子会话** | 从主 Agent 创建的 `origin:'subagent'` **可续聊会话 Agent**（continuation manager 持其 `AgentHandle`）。是**叶子 Tab** |
| **子 Agent** | 会话内派发的阶段性委托（搜索/计划/实现/审查…） | `ctx.subagents.start`（one-shot）或 `startContinuable`（可续聊），在同一会话树里递归深挖 |

**关键实证**：DSH **原生不强制**"子会话不可再生子会话"——`origin:'subagent'` 会话默认也能再创建子会话
（它只是个普通 Agent，拥有 `ctx.agents.createAgent` 能力）。"不可再派生子 Tab" 必须作为**业务约定强制**。

**落地（方式 A）**：给子 Tab 装配会话 `setup` 时，用 `toolFilter`/工具白名单**只给 subagent 工具、不给 `spawn_tab`**
→ 子 Tab 根本没有"开新 Tab"的能力，天然是叶子。这把「子会话/子 Agent」的分界精确翻译成 DSH 的
「子会话有 `spawn_tab`、子 Agent 没有」，注册期就定死，模型无法绕过。

---

## 3. 模型控制 —— 实证结论（可行，但要补一层）

- **默认模型**：per-Agent `agentOptions.model`（+ 全局 `dsh-agent-default-model`）。✅ 原生 —— 每个 Tab 可设独立默认。
- **指定任意模型**：`agentOptions.model/provider` 随时可指定。✅ 原生 —— 需要时直接指定。
- **回退模型（fallback 到不同 provider/id）**：⚠️ **不原生**。DSH 的 retry 在**单条请求的传输层**（`dsh-llm-retry`、`RequestErrorAction kind:'retry'`）——它重试**同一 route/模型**，不是切换到**另一个模型/provider**。pi 里 `fallbackModels`（如 glu→换别家）这种"跨模型链条"在 DSH **没有 per-agent 对应物**。

**结论**：默认/指定模型 = 原生；**"回退链"需要自建** —— 即把 pi 的 `classifyModelFailure`（USAGE_CAP/RATE_LIMIT/AUTH/ERR/PROVIDER…）+ 试下一个候选 + 失败时把子会话**重建/切换 model**（或提示主会话换模型）移植成一个薄层，包在 "spawn_tab / role_subagent" 里。这正是 pi 本来在做、DSH 没给现成的部分。已在 `src/classify.ts` 里移植好判定逻辑。

**「一系列不同模型协作」的落地（对应三种模式的 pipeline）**：是**阶段序列 + 每阶段模型可不同**——子 Tab 会话语境默认模型 + 子 Tab 内每个 `role_subagent` 阶段各自按角色的 config 默认/回退/指定 `agentOptions.model`。即：
- **配置**：每个角色(searcher/planner/plan-reviewer/implementer/code-reviewer/consultant)有自己的默认模型 + fallback 链（pi `config.json` 的 models/fallbackModels 那套，落到 DSH settings/bundle config）；
- **指定**：pipeline 某阶段需要时传 `model` 覆盖（用户点名、或 config 明显不合适/用尽时）；
- **回退**：某阶段模型失败 → 按该角色 fallback 链试下一个候选；USAGE_CAP → 回报主会话决定。
这样一条 workflow 就可能「searcher 用 A 模型、planner 用 B 模型、implementer 用 C 模型」完成 —— 正确复刻 pi 的 multi-model 协作，而不是"整个 Tab 绑死一个模型"。

---

## 4. timer 推进 —— 实证结论（复用 + 薄封装）

- **`dsh-schedule`（已随 base 挂载）**：session-local。到期向 **创建者（owner）自己** 的会话 `followup()` 推一条模型后续转。**不能直接推给另一个子 Tab**。
- **跨会话推消息的原料原生就在**：`Agent.send(msg, target, wakeup)` / `Agent.followup(msg)` / `Agent.steer(msg)` / `Agent.inject(msg)` —— 插件**持有子 Tab 的 `AgentHandle`** 就能直接给该 Tab 推。

**结论**：pi 的 "set-timer(target: {tabRunId}) 到期推给指定 Tab" 用 **插件持 `AgentHandle` + 一个自建的小调度/台账** 实现 (a)（`dsh-schedule` 只用于主会话自促）；`busy 排队` 用 `agent.send(…, target:'followup' 边界, wakeup)` 天然满足（DSH inbox/FIFO 已做）。不需要重造 timer 基础设施。

---

## 5. 文档体系（timeline / changelog / Wiki）—— 照 pi 模板

这些都是**主会话在仓库里维护的文件**，与 DSH 主体无关，直接照原 pi 插件做：

- **timeline / recentwork**: `recentwork.md` / `Timeline/current.md` — `Item NN` 行。
- **changelog**: `changelog.md` + `changelog/YYYY/YYYY-MM.md`（wiki-and-task 模板）。
- **Wiki**: `Wiki/{Concepts,Modules,Architecture,Decisions,Workflows}/`，`status:current`, `source_paths` + Evidence；`wiki-nav` 优先并入。
- **slots 分工**：主会话在 Tab 全部完成后，用 timeline 汇总每一批；changelog 按月；Wiki 只收**主题向**事实，task 叙事只进 timeline/plans。

> 建议：这些约定最好做成 DSH 侧一个**只读展示/校验工具**（`wiki-nav`、`timeline` 校验），让主会话/Tab 都能查阅和追加；否则它只是"提示词约定的文件格式"，Tab 端未必严格执行 —— 原 pi 也是靠 wiki-nav 工具强约束的。

---

## 6. 端到端闭环（DSH 版）

```
spawn_tab(batch N)                       # 主会话 → 创建 N 个子会话(Tab)，写台账，返回 tabIds
   ├─ 每个 Tab 独立会话，装配 role/system prompt + model
   ├─ Tab 内再 role_subagent 派阶段（搜索/计划/实现/审查）   # ctx.subagents 递归
   └─ 台账状态机：dispatched → attached → working → waiting → completed/failed/cancelled/orphaned
   → 子路径：Tab 完成 → 主侧订阅 session-event/Jot notices → 自动唤醒主会话
   → reclaim_tabs(batch N)                # 主会话快照收集各 Tab 结果/产物, 不阻塞
   → 主会话用 timeline 更新进度; 再 spawn_tab(batch N+1)  # 结果喂给下一批
```
超长程（多次重启/长时间）：子会话持久化 + 台账纯文件，主会话重启后 `reclaim_tabs()` / `list_tabs` 恢复；`set_tab_timer` 缺省用 `Agent.send(followup)` 自促。

### 6.1 三种预置模式 = 子 Tab 的三条 subagent pipeline（方式 A 最终确认）

子 Tab 是**完整会话、由一系列不同模型协作**、但**不可再派生子 Tab**（叶子 Tab）。模式由
`spawn_tab(mode)` 写进子 Tab 首轮 prompt，子 Tab 的 Agent 作为**项目经理**，用 `role_subagent`
(searcher/planner/plan-reviewer/implementer/code-reviewer) 按下列 pipeline 逐步推进。

| mode | 首轮前缀 `根据<mode>进行工作<taskId>` | pipeline（subagent 阶段序列） | 产出 |
|---|---|---|---|
| **`workflow`** (默认) | `根据workflow进行工作<taskId>` | ①并行 **searcher** → ②**planner** 写 `plans/` → ③**plan-reviewer** 修订 → ④**implementer** 实现 → ⑤**code-reviewer** 审查修复 → ⑥ Wiki 收尾(searcher) | 实现 + `plans/` + Wiki 功能页 |
| **`research`** | `根据research进行工作<taskId>` | ①并行 **searcher** 最大化搜索 → ②汇总 → 研究报告 → ③ Wiki 主题页维护。**不做** planner/plan-reviewer/implementer/code-reviewer，不写实现计划 | `plans/YYYYMMDD_research_<topic>.md` + Wiki 主题页 |
| **`execute`** | `根据execute进行工作<taskId>` | ①**implementer** 按交接结论/计划实现 → ②**code-reviewer** 审查修复 → ③ Wiki 收尾(E3)。**跳过**搜索与 planner/plan-reviewer | 实现 + 交接材料落地 + 功能页(若有) |

**强制纪律（三种模式共用，照 pi `workflowDisciplineBlock`）**：
- 首轮必须 read `workflow-orchestrator` 技能；你是经理、委派角色执行、**禁止自己一路干完**。
- 先 read 仓库根 `AGENTS.md` 与交接材料（recentwork / plans/ / Wiki 章节清单）。
- Wiki 纪律：任务临时发现只进回复或 `plans/*_research.md`；`task<NN>`/Item/计划步骤**不进 Wiki**；只更新对应功能/主题页；改后重建索引。
- **完成必须 `tab-finish` 向主会话回报**（不回报 = 未完成，主会话一直等）。

**模式 → DSH 落地**：
- `spawn_tab(mode)` 用 pi 的 `buildWorkflowTabPrompt`（照搬：`modePrefix` + `workflowDisciplineBlock` + 交接材料 + 去掉自身的重前缀）生成首轮 prompt。`launch.ts` 的 `normalizeWorkflowPrompt`/`workflowDisciplineBlock`/`modePrefix` 几乎可直接搬进 DSH 插件（去掉 wt/路径部分）。
- 子 Tab 的**工具白名单**：装配会话 `setup` 时只给 `role_subagent` 等子 agent 工具，**不给 `spawn_tab`** → 天然叶子 Tab（禁止再派生子 Tab，方式 A 落地）。
- **模型协作**：子 Tab 会话默认模型 + 子 Tab 内每个 `role_subagent` 阶段各自按角色的 config 默认/回退/指定模型 → 一条 pipeline 可由一系列不同模型完成。

---

## 7. Tab 间通信 + 系统通知/提醒 —— 实证结论（你问的两点）

从 `dsh-subagent`（`continuation.d.ts` / `index.d.ts`）与 `dsh-tool-subagent-report`、
`dsh-tool-subagent-control` README 实证：

### 9.1 已经原生具备的系统渠道（Tab ↔ 主会话，均内置）

| 方向 | 机制 | 现状 |
|---|---|---|
| **Tab 完成 → 主会话（系统自动通知，无需 Tab 回报）** | `notifySettlement()`：任何 continuable 子会话 settle 时，运行时**无条件**造一条 `source:{kind:'subagent-settled', form:'notice', summary, senderSessionId}` 消息投给父会话——idle 父用 `followup`（唤一轮）、busy 父用 `steer`、teardown 用 `inject`；内含子会话 closing 输出 | **原生** —— 这就是 pi 的 event-bus/“tab-finish 自动唤醒主会话”的替代 |
| **Tab 主动回报 → 主会话** | `report` 工具 → `ctx.subagents.reportFrom` → 父 `inject`(quiet) 或 `followup`(wakeup)；`source:{kind:'subagent-report', form:'relay'}` | **原生** —— 即 pi 的 `tab-report` 主动回报 |
| **主会话 → Tab（指令 / 定时推进）** | `send_message`（父→子，`source:{kind:'coordinator', form:'relay'}`）；`Agent.followup/send/steer/inject` | **原生** —— 我的 `set_tab_timer` 就建在此上 |
| **Tab → 主会话的可见提醒状态** | 会话事件里 `subagent-settled` / `subagent-report` 都是 `MessageSourceMap` 的成员，`agent/inbox/inserted` 可订阅 | **原生** —— 可借此推进台账 + 发 toast |

### 9.2 没有原生支持的方向：**兄弟 Tab 之间的直接通信 ❌**

- `send_message` / `interrupt_agent` **只支持 parent→child**（"These tools own only the parent-to-child direction"）。
- `report` **只支持 child→direct-parent**。
- `interrupt_agent` **明确拒绝 sibling 调用者**（"self, sibling, stale, and non-ancestor callers become errored results"）。
- `MessageSource` 的 `relay` 只带单数 `senderSessionId`，授权是 lineage（parent/ancestor）校验。

**即：DSH 没有 sibling-to-sibling 原语。** 要在超长程里做 Tab↔Tab 协作，只能**hub-and-spoke 经主会话中转**：
`Tab A --(report, form:'relay')--> 主会话 --> 主会话 --send_message(coordinator)--> Tab B`。
这正好符合 DSH 的授权模型（relay 授权是父/祖先），且 `coordinator`/`relay` 源就是为“一个 agent 把消息转给另一个”而生的。

### 9.3 “系统通知/提醒”可增强方法（seam 已留好）

1. **`MessageSourceMap` 是 module-extensible**（continuation.d.ts 里 `declare module '@deepseek-ai/dsh-llm'` 展开它）——可加自己的 `kind`，如 `tab-state`（阶段流转）、`batch-done`、`tab-report-relay`，让 UI/主会话一眼区分来源。
2. **订阅 `agent/inbox/inserted`**：主会话监听 `subagent-settled` / `subagent-report` 进箱 → 自动把台账 `working → completed`、发 Windows toast、决定是否唤醒下一批。这是“主会话自动感知”的最佳挂点（比在 `tools/post-execute` 里拦更省、更事件化）。
3. **`notice` 是折叠式提醒**：`subagent-settled` 已用 `form:'notice'` + `summary`（≤120 字符），UI 折叠为一行——这就是“系统提醒而非系统提示”的正确形态。要我加更细的 Tab 提醒（阶段变化、batch 汇总）就扩展成自己的 `notice` 子类型或新增 `tab-*` `form`。
4. **定时推进**：`dsh-schedule` 只做 owner 自促；跨 Tab 推进用 `send_message`/`followup` + 我的 `AgentHandle` 调用（§4）。`busy 排队`由 `Agent.inbox` FIFO 天然保证，不需要 `followUp` 排队标志。

### 9.4 对实现的影响（已实现 ✅）

= **不改 DSH**：Tab↔主 全用原生渠道。已实现并装入 bundle：

1. **主会话订阅 settlement 事件 → 自动推进台账 + toast**：`src/tab-notify.ts` 订阅 `agent/inbox/inserted`，识别 `subagent-settled`/`subagent-report` 源 → 按 `senderSessionId` 匹配台账 Tab → `withPhase(completed)` + Windows toast。即 pi 的 event-bus 体验，落地为事件驱动（不阻塞、不伪造完成）。
2. **扩展 `MessageSourceMap` 加 `tab-state` kind**：`declare module '@deepseek-ai/dsh-llm'` 展开，UI/主会话可从 source.kind 区分 Tab 专属通知。
3. **`relay_to_tab` 中转工具**：`src/relay.ts` —— 主会话侧 hub，按 tabId/childSessionId 解析目标 → `ctx.subagents.followup`（parent→child，source `coordinator`/`relay`）递给目标的下一轮；Tab A 回主会话用原生 `report`，主会话据此中转给 Tab B。兄弟协作的 hub-and-spoke 即告完整。

### 7.5 独立账号额度的 CLI subagent 后端（external-cli 校正）

> **校正**：`cli:claude/codex/agy/atomcode` **不是 API 接入**，而是各自**自带独立账号与额度**的本地 CLI（登录自己账户、消耗自己订阅/套餐）。因此 DSH 的 provider route **替代不了**——route 只认 API 凭据，拿不到这些 CLI 的账号额度。

**作用**：主会话走 API 额度；当 API 额度紧/被套餐上限卡（USAGE_CAP）时，让某角色/某 Tab 的 subagent **壳出本地 CLI 跑**，把这部分账单拨到该 CLI 的独立账号池——主会话额度不动，subagent 照跑。

**迁移形态**：`role_subagent`/`spawn_tab` 的模型选择支持 `cli:<backend>` → 走 `externalCLI.run(...)`（复用 pi `external-cli.ts` 的 spawn/env/超时/kill），结果规格化为 `SubagentResult`；**永不替 CLI 选模型**（`cli:backend/model` 拒绝）；仅当某角色/Tab 的 config 默认/回退**明确**设成某 `cli:` 才用。宜做成独立插件 `@local/dsh-cli-subagent`，避免塞进核心 bundle。

## 8. 需要自建 vs 原生 —— 清单

### 原生复用
- 子会话创建 + lineage + UI 子树（`dsh-agent` / `dsh-client-ui-subagent` / `dsh-session-query`)
- 子进程 subagent（Tab 内再派生，`ctx.subagents`）
- timer 基础设施（`dsh-schedule`，主会话自促）
- 跨会话推消息原料（`Agent.send/followup/steer/inject`）
- 子→父回报（`ctx.subagents.reportFrom`）
- 会话持久化 / 状态（`agent.status` / `session`）
- role 提示词 + `workflow-orchestrator` 技能（`agents/*.md`, skills, `ctx.skills`）

### 自建（这部分是"移植 pi 插件的真正增量"）
| 模块 | 内容 |
|---|---|
| `tab-runs`（spawn_tab / 台账状态机 / reclaim_tabs / tab-status / 完成事件） | Tab 生命周期台账 + 派发/回收工具与命令 |
| `classify.ts` + fallback 层 | 模型失败分类 + /*换模型*/回退链（每 Tab 独立默认/回退/指定） |
| `set_tab_timer`（跨会话推进） | 小调度 + `AgentHandle` 直推 |
| `provenance`（JSONL 溯源） | 谁派了什么 Tab |
| `/tabs` `/launch`-等价命令 | UI 汇总/列表/回收 |
| `wiki-nav` / timeline / changelog 校验工具 | 强约束文档体系纪律 |

### 不移植
- `wt.exe`/launch-tabs 终端派发（DSH 无此概念）
- 手写 event-bus(fs.watch)、async run 台账、自定义 TUI 面板（DSH web + jobs + 子树已覆盖）

---

## 9. 待你确认的 3 个点

1. **Tab 的模型配置粒度**：每个 Tab 独立 `agentOptions.model`（我推荐），还是 Tab 内阶段（role_subagent）也按角色配置回退链？两者都会做，只是优先级。
2. **"回退链"的失败语义**：USAGE_CAP 时，是**自动把该 Tab 换成另一模型续跑**，还是**回报主会话**让主会话决定（pi 原版偏向"回报主会话"/切换到更高阶模型后重跑）？我建议保留 pi 原语义（回报 + 主会话兜底）。
3. **是否要我给「主 header 的子目录树」补一层只读汇总**（比如主会话头部也显示每 Tab 的状态/结果摘要），还是就用原生子树 + 我加的 `/tabs` 命令够了？

确认这 3 点后，我可以把 `docs/` 收口成一份最终实现规格，再按你的节奏动工。当前工作区 `packages/dsh-tab-orchestrator/` 已实现并装入 DSH profile。
