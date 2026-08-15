# pi-subagents-win 功能复刻清单 —— 逐项核对

对照原插件 `C:\Users\Annacomnena\pi-packages\subagent-win` 的全部功能面（工具 / 命令 /
事件钩子 / 支撑子系统），逐项给出 DSH 侧的复刻状态。状态图例：
**✅ 已复刻**（在本 DSH bundle 里可用）· **🟡 部分/需扩展** · **❌ 未复刻或作废**（pi 独有/DSH 无对应） · **➖ 不适用**（DSH 无此概念，无需做）

---

## A. 工具（Tool）

| # | pi 工具 | 职责 | DSH 复刻 | 说明 / 位置 |
|---|---|---|---|---|
| A1 | `subagent-win` | 单/并行/异步角色派发 + `action:status` 查异步 | 🟡 **部分** | 已拆为 DSH 原生 `subagent`/`subagent_fork` + 我的 `role_subagent`（角色派发）。**异步载体改为 DSH jobs/subagent 后台**，不重复 pi 的异步 run 台账。`src/dispatch.ts` |
| A2 | `launch-tabs` | 并行开可见终端 Tab，写台账，返回 runId | ✅ | 已实现 `spawn_tab`（创建子会话 Tab + 台账 + 叶子白名单 + 三模式 prompt）。`src/spawn_tab.ts` |
| A3 | `set-timer` | 设定时器，到期自动推消息推进 | ❌ | DSH 定时基础设施有（`dsh-schedule`/`cordis-plugin-timer`），但我**尚未实现跨 Tab 推进的 timer 命令/工具**。跨会话推进原料（`Agent.followup`/`send_message`）已确认可用。见 D4 |
| A4 | `cancel-timer` | 取消定时器 | ❌ | 同上，未实现 |
| A5 | `list-timers` | 列定时器 | ❌ | 同上，未实现 |
| A6 | `tab-finish` | Tab 完成后主动回报主会话（result.json） | ✅ | DSH 原生 `report` 工具（`subagent-settled`/`report` 通道）+ 我的 settlement 监听。`src/tab-notify.ts` |
| A7 | `tab-report` | Tab 主动中途回报 | ✅ | DSH 原生 `report`（`subagent-report` source）。`src/tab-notify.ts` 感知 |
| A8 | `tab-status` | 查单个/全部 Tab 状态 | ✅ | `reclaim_tabs`/`/tabs`（DSH UI 子树 + 台账）。`src/reclaim.ts` |
| A9 | `reclaim-tabs` | 非阻塞回收结果 bucket(ready/pending/awaitingInput/failed/orphaned) | ✅ | 已实现 `reclaim_tabs`。`src/reclaim.ts` |
| A10 | `relay_to_tab` | （新增）主会话把消息中转给目标 Tab（兄弟协作 hub-and-spoke） | ✅ | 新增，pi 无此工具（pi 靠 tab-finish/报告）。`src/relay.ts` |
| A11 | `wiki-nav` | 渐进式 Wiki 导航查询（tree/around/find/keywords/path/rebuild） | ❌ | **未复刻**。原 pi 自带项目 Wiki 导航；DSH 侧可做独立工具或依赖 `dsh-tool-fs-search`。见 E1 |

---

## B. 命令（Command）

| # | pi 命令 | 职责 | DSH 复刻 | 说明 |
|---|---|---|---|---|
| B1 | `/agents` | 列角色 agent | ✅ | `/role-agents`。`src/commands.ts` |
| B2 | `/runs` | 列异步 run | 🟡 | 换 DSH `job_list`/subagent 列表，未单独实现 |
| B3 | `/links` | 溯源（谁派了什么） | ✅ | `/provenance`。`src/commands.ts` |
| B4 | `/today-usage` | 当日 token 用量汇总 | ❌ | **未复刻**。DSH 有 `dsh-session-stats`/telemetry，需另做聚合。见 E3 |
| B5 | `/sub-models` | 查/设各角色 model/fallback/thinking | 🟡 | 只做了只读 `/role-models`；**写操作改口到 DSH settings/Models UI**，未做交互式 CLI 选择器。见 D6 |
| B6 | `/notify` | Windows toast 开关 | 🟡 | 已注册 `/notify`，但**只读显示状态**，改配置需编辑 cordis.patch / settings。见 D7 |
| B7 | `/launch` | 编排 Tab（非强制弹模板，委派当前 agent 分析后 spawn_tab） | ✅ | 已实现 `/launch`（followup 注入分析指令）。`src/index.ts` |
| B8 | `/timers` | 列定时器 | ❌ | 未实现（同 A3-A5） |
| B9 | `/tabs` | 列全部 Tab | ✅ | 已实现 `/tabs`。`src/reclaim.ts` |
| B10 | `/codex-headers` | 每 provider Codex 请求头兼容 | ❌ | **未复刻**。DSH 有 `dsh-llm` provider-config 等价面，pi 的 `before_provider_headers` 是 pi 独有的 provider 扩展钩子，DSH 无此事件。见 E4 |
| B11 | `/launch`（direct/research/execute 变体） | 直开单 Tab / 研究 / 执行 | 🟡 | `/launch` 已支持；`--direct/-t/--research/--execute` 变体逻辑在 `spawn_tab` 的 mode 参数覆盖，未做独立命令语法 |

---

## C. 事件钩子 / 运行时集成（pi ExtensionAPI 独有）

| # | pi 钩子 | 作用 | DSH 复刻 |
|---|---|---|---|
| C1 | `session_start` | 重置扩展状态/后台资源 | ➖ DSH 常驻服务，无"session 进程启动"概念 |
| C2 | `session_shutdown` | 必清理 interval/watcher，防 stale ctx | ✅ DSH `apply()` 返回 disposer，Cordis 自动 teardown |
| C3 | `agent_start` / `agent_settled` | Tab 附属/完成遥测 | ✅ DSH `agent/created`/「subagent settle notice」+ 我的监听 |
| C4 | `tool_execution_start/end` | subagent 派发/完成通知 toast、goal 完成 toast | ❌ **未复刻全局 toast hook**；现在只在 `tab-notify` settlement/回报时 toast。pi 还 toast 并行成败与 goal 完成。见 D5 |
| C5 | `message_end` | Tab 阶段遥测 | ✅ DSH 会话事件可订阅（未逐个接 untill 需要） |
| C6 | `resources_discover` | 注册 skill 路径 | ✅ `ctx.skills.register` 注册了 workflow-orchestrator。`src/index.ts` |
| C7 | `before_agent_start` | 注入 subagent-win 当前配置/使用纪律到 LLM 上下文 | ❌ **未复刻模型提示注入**。DSH 可用 skill + system-prompt section 达到，可做可不做。见 D8 |
| C8 | `before_provider_headers` | Codex 请求头 | ❌ 同 B10 |

---

## D. 支撑子系统 / 行为细节

| # | pi 子系统 | 职责 | DSH 复刻 | 说明 |
|---|---|---|---|---|
| D1 | 模型失败分类 + fallback 链 | classifyModelFailure + 试下一个模型 + USAGE_CAP 指导换主模型 | ✅ | `src/classify.ts`；`role_subagent`/`spawn_tab` 已用。但**每 Tab 级 fallback（自动重建/换模续跑）尚未做**，现为角色级 + 回报主会话 |
| D2 | 台账状态机 | dispatched→…→completed/failed/cancelled/orphaned + 永不把 waiting/缺结果当 done | ✅ | `src/tab-runs.ts`（phase + bucket） |
| D3 | event-bus（fs.watch 完成自动唤醒主会话） | Tab 完成即感知 | ✅ → 换 DSH 原生 settlement notice + `tab-notify` 监听，无需 fs.watch | `src/tab-notify.ts` |
| D4 | **timer（CAS 领取 / heartbeat 归属 / 邮箱 / GC / 容量）** | 超长程自促 + 推送 | ❌ | **尚未复刻**。DSH 有 `cordis-plugin-timer`/`dsh-schedule`，但 pi 的"定时推到指定 Tab 邮箱 + heartbeat 去重 + GC"语义需在 DSH 上重做，或简化改用 `Agent.followup` 直推 + 简单台账 |
| D5 | **toast 通知全覆盖**（subagent 派发/结束、并行成败、异步完成、Tab 完成/回报、goal 完成） | 桌面提醒 | 🟡 | 只做了 Tab settlement/回报 toast；**未做** subagent 派发/结束/并行成败/goal 完成 toast。`src/notify.ts` 已具全能力，缺挂点 |
| D6 | `/sub-models` 交互式选模型（搜索框、fallback、thinking） | 配置 | 🟡 | 未做交互式 CLI 选择器；改口 DSH settings UI。`/role-models` 只读 |
| D7 | `/notify` 持久化开关 | 配置 | 🟡 | 需写入 settings/cordis config |
| D8 | **模型使用纪律注入**（before_agent_start 那段长指导文本） | 让主会话知道各角色默认模型 + 何时 override | ❌ | 未注入；可用 `role_subagent` 工具 description + skill 部分覆盖，但 pi 那段详细指导（模型选择优先级/consultant 规则/Tab 编排）未照搬进模型上下文 |
| D9 | 溯源 links.jsonl | `recordLink`/`listLinks`/`groupLinksBySession` | ✅ | `src/provenance.ts`（record/list） |
| D10 | 身份判定（isTabSession/isMainSession/isSubagent/`--tab-run-id`） | 区分主/子agent/Tab、防递归 | 🟡 | DSH 天然以 Agent/Session 区分；`isSubagent`-类防护由 `toolFilter`+子会话 origin 达成。pi 的 flag 机制已无意义（DSH 无进程级 Tab） |
| D11 | 用量聚合（subagent-usage + main sessions 当日汇总） | `/today-usage` | ❌ | 见 E3 |
| D12 | 异步子 agent 生命周期（RUNS_DIR jsonl + `action:status` 轮询） | 异步 run | 🟡 | 换 DSH jobs/subagent 后台 + `job_output`/`list_agents`；pi 的自定义异步台账不再需要 |
| D13 | 异步任务 TUI 面板（opencode 风格 widget + 状态栏 + 完成 toast） | UI | ➖→✅ | DSH web 有 `dsh-client-ui-jobs`/`dsh-client-ui-subagent` 原生子树；无需自定义，等效或更优 |

---

## E. 未复刻（候选下一步）

| # | 项目 | 说明 / 建议 |
|---|---|---|
| E1 | **`wiki-nav`**（tree/around/find/keywords/path/rebuild） | 独立的项目 Wiki 导航工具。建议做成独立 DSH tool 插件（可复用），或接 `dsh-tool-fs-search`。**高价值** |
| E2 | **`external-cli`（cli:claude/codex/agy/atomcode 后端）** | pi 把它当模型后端；DSH 已有 `dsh-llm-pi-ai`/adapter 生态。仅当确需 shell 出到那些 CLI 才做。可选 |
| E3 | **`/today-usage` 用量聚合** | 需把 DSH `session-stats`/`session/event` 用法量从所有会话聚合到一个本地日。可做，非核心 |
| E4 | **`codex-headers`** + `before_provider_headers` | pi 的 provider 请求头兼容钩子，DSH 无此事件；需要的话映射到 DSH `llm` adapter 层。通常不需要 |
| E5 | **`wiki-semantic`（semantic-terms 语义扩展）** | 依赖 embedder（pi 用 `~/.pi/agent/embeddings.json` / usearch）。可选，配合 E1 |
| E6 | **timer 完整语义**（D4） | 若要 pi 的"定时推给指定 Tab + heartbeat 去重 + 邮箱 + GC"，需在 DSH 上重做薄层。**高价值（超长程自促）** |
| E7 | **toast 全覆盖 + 模型纪律注入**（D5/D8） | 补上 subagent 派发/结束/并行成败/goal 完成 toast，以及把模型使用纪律注入主会话上下文 |
| E8 | **Tab 级 fallback（自动换模续跑）** | 当前是角色级 fallback + USAGE_CAP 回报；如需"Tab 整体配额用尽→自动换更高阶模型续跑"需加 |

---

## 状态汇总

- **已复刻（核心闭环）**：`spawn_tab`、`role_subagent`、`reclaim_tabs`、`/tabs`、`/launch`、`/role-agents`、`/role-models`(只读)、`/provenance`、`/notify`(只读)、`relay_to_tab`、settlement 感知 + 台账推进 + toast、`tab-state` source kind、失败分类、溯源、三模式 pipeline、叶子 Tab 白名单。
- **未复刻（主要缺口）**：
  1. **timer 完整语义**（set/cancel/list-timers + 跨 Tab 推进 + heartbeat/GC）—— 超长程自促的关键
  2. **`wiki-nav` 项目 Wiki 导航** —— 高价值文档体系工具
  3. **toast 全覆盖**（subagent 派发/结束/并行成败/goal）
  4. **模型使用纪律注入**（把 pi 那段配置/override/consultant 纪律写进 DSH 模型上下文）
  5. **`/today-usage` 用量聚合**
  6. **Tab 级 fallback 自动换模续跑**
  7. external-cli / codex-headers（可选，通常不做）

> 此清单已含 DSH 侧新增的 `relay_to_tab` / `tab-state` / settlement 监听 —— 这些是 DSH 原生能力下对 pi 功能的**等价或增强**，而非额外缺口。
