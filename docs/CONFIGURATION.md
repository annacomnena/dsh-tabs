# 配置 dsh-tab-orchestrator

插件的可配项都进了 DSH 的 **`settings`** 系统，即一个 `tab-orchestrator` 设置命名空间 ——
在 **web GUI 的 Settings 页** 里可直接编辑，也支持命令编辑。**值在运行时实时读取**
（不是改完重启），所以配完立刻生效。

## 一、可配项（`tab-orchestrator` 命名空间）

| 字段 | 类型 | 默认 | 含义 |
|---|---|---|---|
| `models` | `dict<role, string>` | 见下 | 每个角色的默认 subagent 模型（`provider/model`；空字符串 = 走 harness 默认） |
| `fallbackModels` | `dict<role, string[]>` | `{}` | 每个角色的回退模型链（按顺序试） |
| `labels` | `dict<role, string>` | 角色名 | 展示用标签 |
| `notifications` | `boolean` | `true` | Windows toast 总开关 |
| `wikiEnabled` | `boolean` | `false` | **是否启用 Wiki 文档系统**。默认关 —— 因为它吃搜索/Wiki 验证模型额度，仅在你有充足额度时手动开 |
| `codegraphEnabled` | `boolean` | `false` | 是否启用 CodeGraph 结构工具（需本机 `codegraph` 可用） |

默认角色集合（models 无值时各自走 harness 默认）：
`searcher, planner, plan-reviewer, implementer, code-reviewer, consultant`

## 二、怎么配

### 方式 1：web Settings 页（推荐）
**Settings → Plugins → Tab Orchestrator** 卡片（插件自己的配置页面）：
- 每个角色一个 `<select>` 点选 `provider/model`（如 `opencode-go/deepseek-v4-flash`、`cli:agy`）。
- 功能开关：`wikiEnabled`、`notifications`、`codegraphEnabled` 逐一勾选，改动即写入 `settings.yaml`。

> 说明：这个命名空间能被浏览器读/写，是因为插件在 Host 侧把自己登记成了 configurable LLM
> provider（settingsNs=`tab-orchestrator`），走的是 DSH 官方暴露通道，**不依赖 / 无需改任何框架白名单**。

### 方式 2：设置文档 `$DSH_HOME/settings.yaml`
```yaml
tab-orchestrator:
  models:
    searcher: opencode-go/deepseek-v4-flash
    implementer: cli:agy          # 走 Antigravity 独立账号额度
  wikiEnabled: false
  notifications: true
```

### 方式 3：斜杠命令
- `/role-models` —— 列出各角色当前模型。
- `/role-models searcher=opencode-go/deepseek-v4-flash` —— 设单个角色模型。
- `/role-models wiki on|off` —— 开关 Wiki。
- `/notify on|off` —— 开关 Windows 通知。

## 三、模型可选择性（你提的第一点）

- **每角色单独可选**：在 Settings/命令里给 `searcher`/`planner`/`implementer`… 配各自的
  `provider/model`。`role_subagent` 每发一次派发都**实时读当前配置**来决定用哪个模型。
- **每次派发仍可临时覆盖**：调用 `role_subagent({ agent, task, model })` 传 `model` 只对**本次**
  生效（不改配置），且高于配置默认。回退链在失败时自动按 `fallbackModels` 走。
- **`cli:*` 独立额度**：某角色想用独立账号额度（如 Antigravity/AtomCode）就把它的 model 设成
  `cli:agy` / `cli:atomcode` —— 派发时壳出本地 CLI，走那家的账。

## 四、Wiki 开关（你提的第二点）

`wikiEnabled` **默认关闭**。开启前请确认：你有**充足额度**的模型来跑 searcher / Wiki 章节验证
（`wiki_nav` 的 find/around/rebuild、searcher 的 Wiki 维护都吃模型额度）。未开启时：
- `wiki_nav` 返回"wiki 系统未启用"提示；
- searcher / workflow 技能里的 Wiki 维护环节被告知跳过。

## 五、回溯兼容

早期版本把配置写在 `cordis.patch.yml` 的 `config:`。现在那些字段成了 settings 的 **base 层**：
`base < user`，即用户文档 `settings.yaml` / Settings UI 的改动优先于 cordis patch 的默认值。
没配就用 cordis patch 默认（向后兼容不破坏）。
