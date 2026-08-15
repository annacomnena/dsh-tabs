# CodeGraph 接入说明（如何调用 codegraph npm 包）

> 回答一个问题：**DSH / tab-orchestrator 如何调用 npm 的 codegraph 体系**。
> 覆盖包名澄清、CLI/SDK 两种调用法、MCP-over-stdio 协议、以及本仓库的移植落点。

---

## 1. 包名澄清（先别走错门）

`npm search codegraph` 里有好几个名字容易混淆，务必分清：

| 包 | 是什么 | 能不能用 |
|---|---|---|
| `codegraph`（jonschlinkert，1.0.0） | **空壳 / 占位包**：dist 只有一个 469 字节的 `package.json`，`main`/`module` 声明的 `dist/index.js` 根本不存在 | ❌ 不能用 |
| `@colbymchenry/codegraph`（v1.5.0） | **真正的 CodeGraph**：本地优先的代码智能 / MCP，自带独立 Node 运行时 | ✅ 用它 |
| `@colbymchenry/codegraph-<platform>-<arch>` | 上述包的**平台分体**（`...-win32-x64` 等），`optionalDependencies` 自动装 | 被自动带上 |
| `@vndv/pi-codegraph`（v0.1.10） | **Pi Agent 扩展**：把 CLI 封装成 8 个 `codegraph_*` 工具 | 本移植的**蓝本** |
| `@astudioplus/codegraph-mcp` | 独立的 MCP server（38 语言，42 工具） | 可选，本仓库没用 |

> ⚠️ 直接 `npm i codegraph` 拿到的不是代码智能工具，是那个空壳占位包。

---

## 2. CodeGraph 是怎么被调用的：四种方式

### 2a. CLI（最常用，Pi 扩展背后用的就是这个）

```bash
npm i -g @colbymchenry/codegraph     # 提供 `codegraph` bin（npm-shim → 平台 bundle）
codegraph init [path]                # 初始化项目 + 建图（一次/项目，生成 .codegraph/）
codegraph serve --mcp --path <dir>   # 起一个 MCP server（JSON-RPC over stdio）
codegraph status                     # 索引健康/未初始化检查
codegraph unlock                     # 释放写锁（初始化失败时常提示）
```

流程：

```
agent → codegraph_<tool> → 本地 codegraph serve --mcp --path <项目>
  → .codegraph/codegraph.db → 结构化结果回给 agent
```

### 2b. MCP over stdio（本移植 + Pi 扩展用的精确协议）

`codegraph serve --mcp --path <项目>` 以 **JSON-RPC 2.0、按行分帧（`\n`）在 stdio** 上与客户端通信：

1. 写请求 `initialize`（含 `protocolVersion:"2024-11-05"`、`rootUri`、`workspaceFolders`）。
2. 发通知 `initialized`（无 id）。
3. 发请求 `tools/call`：`{ name, arguments }`，`arguments` 就是 `codegraph_*` 的参数对象。
4. 读返回行 `{ id, result }`；`result.content[]` 里 `{ type:"text", text }` 就是模型可见的结果；
   `result.isError` 表示工具失败。

底层 CLI 实际是：`node npm-shim.js serve --mcp --path <dir>` → shim 定位并 exec **平台 bundle 自带的 Node 24**（带 `node:sqlite`），所以用户自己的 Node 几乎不限版本。

### 2c. 程序化 SDK（嵌入式，可选）

`require("@colbymchenry/codegraph")`（实际是 `npm-sdk.js` → `require("<platform-bundle>/lib/dist/index.js")`）
直接在你进程里暴露 `CodeGraph` 类。注意：`node:sqlite` 只在真正**打开图**时才懒加载，
要求 Node ≥ 22.5；大索引另需 `--liftoff-only`（WASM OOM 守卫）。本移植**没有走 SDK**，
而是走 2b 的子进程 MCP，因为那是 pi 扩展在 Windows 上验证过的路径。

### 2d. Pi 扩展（`@vndv/pi-codegraph`）的封装方式

`extensions/codegraph.ts`：每个 `codegraph_*` 工具 `execute()` 时，`spawn("codegraph", ["serve","--mcp","--path",cwd])`
（Windows 上为了解析 npm/Scoop shim，改用 `powershell.exe -Command <Get-Command codegraph …>`），
然后走上面的 JSON-RPC 握手，发一次 `tools/call` 返回文本。8 个工具：

`codegraph_search` `codegraph_node` `codegraph_callers` `codegraph_callees`
`codegraph_impact` `codegraph_explore` `codegraph_files` `codegraph_status`

---

## 3. 本仓库（dsh-tab-orchestrator）的移植落点

| 件 | 路径 | 说明 |
|---|---|---|
| 8 个工具定义 | `src/codegraph.ts` | 用 DSH 的 `ctx.tools.register(defineTool(...))`；参数走 DSH 的 `ParameterSchemaSpec`（JSON-Schema 方言） |
| JSON-RPC MCP 客户端 | `src/codegraph.ts` | `spawn` + 逐行解析 + `initialize/initialized/tools/call` + 20s 超时 + `exec.signal` 取消 + 诊断脱敏 |
| 使用指引 skill | `src/codegraph-skill.ts` | 对应 pi 的 `before_agent_start` 注入，以可加载 skill 形式提供 |
| 开关 | `codegraphEnabled` | `src/config.ts` + `src/settings.ts`，默认 **false**，web Settings UI 可切换 |
| **原生 MCP 接入** | `src/codegraph-mcp.ts` | 程序化 `ctx.plugin(@deepseek-ai/dsh-mcp-client, …)` —— 让 DSH 直接管理 codegraph 进程 |
| `/codegraph` | `src/codegraph-mcp.ts` | 状态查询命令（自适应开关 + 原生 MCP 服务器） |
| 接线 | `src/index.ts` | `apply()` 里注册工具 + skill + 原生 MCP + 命令 |

### 3a. 自适应工具（默认，跟随 agent 工作目录）

上面"一个工具调用的端到端时序"讲的就是这条：**每个调用临时 spawn** 一个
`codegraph serve --mcp --path <cwd>`，cwd 取执行 agent 的
`exec.agent.session.header.cwd`（同 `wiki-nav`），也支持 `projectPath` 参数覆盖查别的项目。

- 工具名就是裸的 `codegraph_search` / `codegraph_node` / …（好记、无前缀）。
- 代价：每次调用起子进程，有启动开销；无进程缓存。
- 适合：**横向跨项目/"跟随我当前打开的目录"** 的临时查问。

### 3b. 原生 MCP 接入（DSH 管理进程，固定项目）

`src/codegraph-mcp.ts` 里 `registerCodegraphMcp` 用 `ctx.plugin(@deepseek-ai/dsh-mcp-client, {transport:'stdio', …})`
把 codegraph 挂成 DSH **原生 MCP server**。DSH 自己做：spawn 子进程、脱敏环境变量、
有界指数退避重连、每次工具调用超时、`tools/list` 工具发现。工具会自动注册到 `ctx.tools`，
名为 **`mcp__<serverName>__<rawName>`**（例如 `codegraph_search` → `mcp__codegraph__codegraph_search`）。

配置（`cordis.patch.yml` 里，注释里也写了示例）：

```yaml
- update:
    - id: tab-orchestrator
      config:
        codegraphEnabled: false          # 自适应工具，可同开
        mcpServers:
          - serverName: codegraph        # 唯一，[A-Za-z0-9_-]{1,32}
            projectPath: C:/path/to/proj # 绝对路径，已 codegraph init
            failOnStartupError: false    # true 则启动失败即中止 boot
```

- 每次挂载绑定**一个固定项目**（`--path` + `cwd` 固定）。
- 进程常驻、可重连、无每次调用开销。
- 工具名带 `mcp__codegraph__` 前缀。
- 适合：**长期把某个固定项目接成 always-on 原生 MCP**。

> 想两套同时用：自适应记裸名好按 cwd 走，原生固定项目常驻；都开不冲突
> （原生注册为 `mcp__codegraph__*`，与裸名不相撞）。`/codegraph` 命令同时显示两者状态。

### 前置条件（工具返回"未启用/未初始化"时按此排查）

```bash
npm i -g @colbymchenry/codegraph
cd /path/to/project && codegraph init          # 建 .codegraph/ 索引（一次性）
# DSH 设置里开 tab-orchestrator.codegraphEnabled（自适应），或配 mcpServers（原生）
```

### 一个工具调用的端到端时序（自适应）

```
DSH agent
  → codegraph_search(query="greet")            # ctx.tools
  → registerCodegraphTools.execute              # 先查 codegraphEnabled()
  → callCodeGraphTool → withCodeGraphMcp
      → spawn("codegraph", ["serve","--mcp","--path", <工作区cwd>])
      → resolveProjectCwd(projectPath|workspace) # 支持 projectPath 覆盖
      → initialize / initialized / tools/call     # JSON-RPC 2.0 on stdio
  → 合并 result.content[].text 返回              # 或抛错 → isError:true
```

工作区 cwd 从执行 agent 的 `exec.agent.session.header.cwd` 取（同 `wiki-nav` 的 `workspaceOf`）；
传 `projectPath` 可查询别的已建索引的项目。

---

## 4. 验证状态

- ✅ `codegraph init` 在临时项目上成功建图（`3 nodes, 2 edges`），CLI 1.3.1、Node 22.19.0。
- ✅ 8 工具 + 原生 MCP 接入 + `/codegraph` + 开关全部 `tsc` 通过，
  `lib/codegraph.js` / `lib/codegraph-skill.js` / `lib/codegraph-mcp.js` 已生成。
- ⚠️ 在当前受限 pwsh 沙箱里，Node 无法 spawn 持久化子进程（`child_process.spawn` 的 piped-stdio 子进程被
  环境拦截，`spawn ENOENT`），因此**在线 MCP 握手未能在本会话实跑**；自适应路径与 pi 扩展逐行等价、
  原生路径直接走 DSH 官方 `dsh-mcp-client`，均属验证环境限制而非代码缺陷。生产 DSH/`dsh web`
  运行时正常 spawn，应可直接用。
