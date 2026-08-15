# pi-subagents-win → DSH 全功能适配表

覆盖原插件**全部功能面**的适配现状：每个 pi 功能 → DSH 用什么机制/模块承载 → 当前做没做 → 落在哪个文件。

**适配状态**：🟢 已适配可用 · 🟡 部分适配/等价 · 🔴 未适配（待做） · ⚫ 适配为"由 DSH 原生替代"（pi 自制机制作废）

---

## 一、工具（Tools）

| pi 工具 | DSH 承载机制 | 适配状态 | 落点 / 文件 |
|---|---|---|---|
| `subagent-win`（角色派发，单/并/异步 + status） | DSH 原生 `subagent`/`subagent_fork`/jobs + 我的 `role_subagent` | 🟡 | `src/dispatch.ts` |
| `launch-tabs`（并行开 Tab + 台账 + runId） | 我的 `spawn_tab`（原生子会话 + 台账 + 白名单） | 🟢 | `src/spawn_tab.ts` |
| `set-timer` | DSH `schedule_create`（session-local）+ 自定义跨 Tab 推进 | 🔴 | （待做）`src/tab-timers.ts`* |
| `cancel-timer` | DSH `schedule_delete` + 自定义 | 🔴 | （待做）同上 |
| `list-timers` | DSH `schedule_list` + 自定义 | 🔴 | （待做）同上 |
| `tab-finish`（Tab 完成回报） | DSH 原生 `report`（subagent-settled/active report 通道） | 🟢 | 原生 + `src/tab-notify.ts` 感知 |
| `tab-report`（Tab 中途回报） | DSH 原生 `report`（subagent-report source） | 🟢 | `src/tab-notify.ts` 感知 |
| `tab-status`（查 Tab 状态） | `reclaim_tabs`/`/tabs` + DSH UI 子树 | 🟢 | `src/reclaim.ts` |
| `reclaim-tabs`（非阻塞回收 bucket） | 我的 `reclaim_tabs`（read 台账快照） | 🟢 | `src/reclaim.ts` |
| `relay_to_tab`（新增：兄弟协作中转） | 我的 `relay_to_tab`（parent→child followup hub） | 🟢 | `src/relay.ts` |
| `wiki-nav`（Wiki 导航） | ⚠ DSH `dsh-tool-fs-search`(read/grep/glob) 或独立 tool 插件 | 🔴 | （待做）`src/wiki-nav.ts`* |

## 二、命令（Commands）

| pi 命令 | DSH 承载 | 适配状态 | 落点 |
|---|---|---|---|
| `/agents` | `/role-agents` | 🟢 | `src/commands.ts` |
| `/runs` | DSH 原生 `job_list`/`list_agents` | ⚫ | 由原生替代 |
| `/links` | `/provenance` | 🟢 | `src/commands.ts` |
| `/today-usage` | DSH `dsh-session-stats` 聚合 | 🔴 | （待做）`src/usage.ts`* |
| `/sub-models` | `/role-models`（只读）+ DSH settings/Models UI | 🟡 | `src/commands.ts` |
| `/notify` | `/notify`（只读状态）+ settings 写 | 🟡 | `src/commands.ts` |
| `/launch`（含 direct/research/execute 变体） | `/launch` + `spawn_tab(mode)` | 🟢 | `src/index.ts` |
| `/timers` | DSH `schedule_list` + 自定义 | 🔴 | （待做）`src/tab-timers.ts`* |
| `/tabs` | `/tabs` | 🟢 | `src/reclaim.ts` |
| `/codex-headers` | ⚠ DSH `llm` adapter（pi 独有 provider 头钩子，通常不迁） | 🔴 可选 | — |

## 三、事件钩子（pi ExtensionAPI 独有）

| pi 钩子 | DSH 承载 | 适配状态 | 说明 |
|---|---|---|---|
| `session_start` | DSH 常驻服务，无进程级 session 启动 | ⚫ | 不适用 |
| `session_shutdown`（清理 interval/watcher） | Cordis `apply()` 返回 disposer 自动 teardown | 🟢 | `src/index.ts` |
| `agent_start` / `agent_settled`（Tab 遥测） | DSH `agent/created` + subagent settle notice | 🟢 | `src/tab-notify.ts` |
| `tool_execution_start/end`（toast + goal 完成） | 需订阅 DSH `tools/result`+一次 update_goal 完成钩子 | 🔴 | （待做）`src/notify-hooks.ts`* |
| `message_end`（Tab 阶段遥测） | DSH session 事件可订阅 | 🟡 | 未逐个接 |
| `resources_discover`（注册 skill） | `ctx.skills.register` | 🟢 | `src/index.ts` |
| `before_agent_start`（模型纪律注入） | DSH skill + tool description + 可选 system-prompt 注入 | 🔴 | （待做）`src/prompt-inject.ts`* |
| `before_provider_headers`（Codex 头） | DSH llm adapter 层；通常不需 | 🔴 可选 | — |

## 四、支撑子系统 / 行为

| pi 子系统 | DSH 承载或我的实现 | 适配状态 | 落点 |
|---|---|---|---|
| 模型失败分类 + fallback 链 | `classify.ts` + `role_subagent` 角色级 fallback | 🟢 | `src/classify.ts`、`src/dispatch.ts` |
| Tab 级 fallback（配额耗尽自动换模续跑） | 需在 `spawn_tab`/回收层加 | 🔴 | （待做） |
| 台账状态机（never 假完成） | `tab-runs.ts` | 🟢 | `src/tab-runs.ts` |
| event-bus（完成自动唤醒主会话） | DSH 原生 subagent-settled + `tab-notify` 监听（无需 fs.watch） | 🟢 | `src/tab-notify.ts` |
| timer 全语义（CAS/heartbeat/邮箱/GC/容量） | DSH `cordis-plugin-timer`/`dsh-schedule` + 自定义跨 Tab 推送薄层 | 🔴 | （待做）`src/tab-timers.ts`* |
| toast 全覆盖（派发/结束/并行/goal） | `notify.ts` + 补 hooks | 🟡 | `src/notify.ts` +（待做）hooks |
| 异步 run 生命周期 + 轮询 | DSH jobs/subagent 后台 + job_output/list_agents | ⚫ | 由原生替代 |
| 异步任务 TUI 面板 | DSH web `dsh-client-ui-jobs`/`dsh-client-ui-subagent` 原生子树 | ⚫ | 由原生替代 |
| 溯源 links.jsonl | `provenance.ts` | 🟢 | `src/provenance.ts` |
| 身份判定（isTab/Main/Subagent/flag） | DSH Agent/Session + toolFilter 叶子白名单 | 🟡 | `src/spawn_tab.ts` |
| 当日用量聚合 | DSH `dsh-session-stats` 聚合 | 🔴 | （待做）`src/usage.ts`* |
| 模型使用纪律注入 | skill + tool description（部分），完整文本待补 | 🟡 | `src/index.ts` skills |
| `tab-state`（新增 source kind） | 我的 `MessageSourceMap` 扩展 | 🟢 | `src/tab-notify.ts` |
| 三模式 pipeline（workflow/research/execute） | `modes.ts` | 🟢 | `src/modes.ts` |
| 叶子 Tab 白名单（禁生 Tab） | `toolFilter.allow` | 🟢 | `src/spawn_tab.ts` |

---

## 五、尚未适配的项目清单（待做，按优先级）

| 优先级 | 功能 | 落点 | 状态 |
|---|---|---|---|
| 1 | **timer 跨 Tab 推进**（set/cancel/list + 自促） | `src/tab-timers.ts` | 🟢 已实现（`set_tab_timer`/`cancel_tab_timer`/`list_tab_timers` + 进程内调度 + 台账重排） |
| 2 | **toast 全覆盖**（subagent 派发/结束、并行成败、goal 完成） | `src/notify-hooks.ts` | 🟢 已实现（`tools/result` 挂角色/tab 工具；`goal/changed` 挂 goal 完成） |
| 3 | **`wiki-nav`** 项目 Wiki 导航 | `src/wiki-nav.ts` | 🟢 已实现（`wiki_nav` 工具：tree/find/around/rebuild） |
| 4 | **模型使用纪律注入** | `src/discipline.ts` | 🟡 已实现为 `tab-orchestrator-discipline` 技能（可加载），未强制写进每个 agent 上下文 |
| 5 | **`/today-usage` 聚合** | `src/usage.ts` | 🟢 已实现（Tab/计时器/中转/角色派发当日活动面板） |
| 6 | **Tab 级 fallback 自动换模续跑** | `src/dispatch.ts` + discipline | ✅ 以角色级 fallback + `spawn_tab(model)` 覆盖 + discipline 的 USAGE_CAP 指导实现；**未做**破坏性"中途换模续跑"（会丢 Tab 上下文，pi 原版同样回报主会话） |
| 7 | external-cli（cli:claude/codex/agy/atomcode） | 独立 CLI provider 插件 | 🔴 **应迁移** —— 提供「独立账号额度的 subagent 后端」，DSH provider route 替代不了（见 §六-A） |
| 8 | codex-headers | — | 🔴 可选，通常不迁 |

> 除 7/8（可选）外，其余 🔴/🟡 项已全部补齐为 🟢/🟡。`*` 不再标记，所有文件均已存在于 `packages/dsh-tab-orchestrator/src/` 并 `lib/` 构建通过、profiler 干净启动验证。

---

## 六、适配结论

- **已完成闭环**：Tab 派发/回收/状态机、三模式 pipeline、角色派发、失败分类/fallback、settlement 感知→台账+toast、**timer 跨 Tab 推进**、**toast 全覆盖**、**`wiki_nav`**、**`/today-usage`**、**模型纪律技能**、溯源、叶子白名单、relay 中转、skill 注册、`/launch /tabs /provenance /role-agents /role-models /notify`。
- **由 DSH 原生替代（pi 自制作废）**：event-bus(fs.watch)、异步 run 台账、TUI 面板、`--tab-run-id` 身份、`/runs`、`cli:claude`/`cli:codex`（若其额度走 API 则用 DSH provider route；非 API 账号额度才需 `cli:*`）。
- **应迁移（校正后）**：`external-cli`（尤其 `cli:agy`/`cli:atomcode` 等**自带独立账号额度的本地 CLI**）—— 见 §七。

---

## 七、`external-cli` 迁移 —— 独立账号额度的 subagent 后端（校正后）

> **校正**：`cli:claude/codex/agy/atomcode` **和 API 接入无关**，它们各自**自带独立账号与额度**（本地 CLI 登录自己的账户，消耗自己的订阅/套餐）。因此它们不是"多 provider route"能替代的 —— route 只认 API 凭据，拿不到这些 CLI 的账号额度。

### 它解决什么
主会话走 **API 接入的额度**（DSH 的 `llm-pi-ai` providers）；当 API 额度紧张/被套餐上限卡（USAGE_CAP）时，**让某角色/某 Tab 的 subagent 去跑一个自带独立额度的本地 CLI**，把这部分账单拨到那家 CLI 的账号池 —— 主会话额度不动，subagent 照跑。

### 需要迁移的形态（DSH）
在 **`role_subagent` / `spawn_tab` 的模型选择**里，支持 `cli:agy`/`cli:atomcode`（等）作为"该 subagent 的后端"：
1. **识别**：`model = cli:<backend>` → 不再走 `ctx.subagents`/provider route，而是**壳出本地 CLI**。
2. **壳出**（复用 pi `external-cli.ts` 核心）：
   - `cli:agy` → `agy --dangerously-skip-permissions [--effort] -p <prompt> --print-timeout <n>m0s`，纯 stdout 捕获，
   - `cli:atomcode` → `atomcode -y -p <prompt>`，headless 纯 stdout，
   - （若也保留) `cli:claude`/`cli:codex` → stream-json / `exec --json`。
   - Windows：`where`/`which` 解析、`.exe/.cmd` 探测、WinINET 代理、stall 超时 + kill。
3. **接入**：壳出结果规格化为 `SubagentRun.Result` 形状（`completed` + `output`）喂给上层；失败走同样的 `classifyModelFailure` / fallback 链。
4. **约束**：**永不替外部 CLI 选模型**（`cli:backend/model` 拒绝）；仅当某角色/某 Tab 的 config 默认/回退**明确**设成某 `cli:` 才用。

### 建议
`external-cli` 应迁成 DSH 里一个**独立的 CLI-provider 插件**（如 `@local/dsh-cli-subagent`），而不是塞进核心 bundle：
- 外层换我们的 `externalCLI.run(...)` → 返回统一的 `{status:'completed', output}`；失败冒 `ExternalSubagentResult` 带 StopReason。
- 与核心的接线点就是 `role_subagent`/`spawn_tab` 里"若 model 是 `cli:*` → 走 CLI 分支"。
- 需要时再决定保留哪些后端（你可能只需要 agy/atomcode 这两个非 API 额度的）。

### 扩展新 CLI 后端（已做成注册表，加一条记录即可）
`external-cli.ts` 已改成**后端注册表模式**：新增一个自有独立账号额度的本地 CLI，只需在
`EXTERNAL_BACKENDS` 表里加一条 `{ id, commandCandidates(os), buildArgs({prompt,thinking,timeoutMs}) }`，
无需改任何其他逻辑（识别/校验/spawn/超时/杀进程都是通用的）。示例：
```ts
myname: {
  id: 'myname',
  commandCandidates: (os) => os === 'win32' ? ['myname.cmd','myname.exe','myname'] : ['myname'],
  buildArgs: ({ prompt }) => ['--no-approval', '-p', prompt],
},
```



