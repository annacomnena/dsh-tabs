# 客户端 Settings 插件 — 已构建 + 现状

## 状态：✅ 已构建并接入（2026-08-14 修复 loader 注册 id）
- **浏览器 bundle 已手写并存放**：`client/lib/index.js` —— 用 DSH 客户端插件的标准格式
  `window.__ModuleLoader__.load({ id, factory })`，对照 `@deepseek-ai/dsh-client-locale` 的最小模板手写（无需 tsdown）。
- **package.json** 已恢复 `dsh.client`（`platform: web`，inject `client-runtime`/`client-ui-settings`）+ `./client` 导出 → `client/lib/index.js`。
- **`dsh web` 干净启动通过**（客户端 bundle 存在，不再 `client bundles not found`）。
- **曾出的 bug（已修）**：`__ModuleLoader__.load` 的 `id` 误写成 `@local/dsh-tab-orchestrator/settings`，而 `dsh-client-modules`
  的 boot graph 行 id 是**裸包名**（`graphRow(packageName)`），`arrive()` 在脚本加载后校验
  `factories.has("@local/dsh-tab-orchestrator")` → 报
  `loaded without registering "@local/dsh-tab-orchestrator" via __ModuleLoader__.load`。
  修复：`id` 改为裸包名 `@local/dsh-tab-orchestrator`（对照 `dsh-client-locale`/`dsh-client-ui-settings-models` 的
  bundle 首行，它们注册的正是裸包名）。
- **第二个 bug（已修）**：`useSyncExternalStore(scope.subscribe, scope.getSnapshot)` 传的是**未绑定的方法引用**——
  真实 `SettingsScopeController` 的方法是 `this.store` 类方法，React 以普通函数调用时 `this === undefined` →
  浏览器报 `Cannot read properties of undefined (reading 'store')`。修复：包一层闭包
  `(cb) => scope.subscribe(cb)` / `() => scope.getSnapshot()`（TS 阅读版一直是闭包写法，手写 JS 版回归了）。
- **第三个 bug（已修）**：bundle 注册的槽从 `settings.section`（独立页面）改成 `settings.plugin.item`
  （Plugins 各 tab 里的卡片）。`inject` 声明为 `["slots","connection","settingsScope"]`。
- **回归防护**：`client/verify-loader.mjs` 按真实加载器契约回放：安装 `__ModuleLoader__` 注册点 → 执行 bundle →
  断言 `factories.has(裸包名)`（arrive 检查）→ materialize factory → `apply(ctx)` 注册
  `{ name: "settings.plugin.item", id: "tab-orchestrator", order }` → 组件渲染。mock scope 用**类方法**
  （`this.store` 语义），传未绑定引用会抛错——loader/绑定 bug 都被它锁住。`node client/verify-loader.mjs` 全绿。

## 它做了什么
在 web Settings → **Plugins** 页新增一张 **Tab Orchestrator** 卡片（configurable tab）：
- 每种角色（searcher/planner/plan-reviewer/implementer/code-reviewer/consultant）一个 `<select>`，
  可点选 `provider/model`（从 Host `llm.models` wire 读，回退到 `llm-pi-ai` settings，另附 `cli:*` 独立额度后端）；
- 功能开关：`wikiEnabled`、`notifications`、`codegraphEnabled` 逐一勾选，改动即 `scope.set` 写盘；
- 只读（`!snap.writable`）时禁用输入。

> 能读/写 `tab-orchestrator` 命名空间，是因为 Host 侧把它登记成 configurable LLM provider
> （settingsNs=`tab-orchestrator`），走 DSH 官方暴露通道；**不依赖改框架白名单**（见 `FRAMEWORK-PATCH.md`）。

## 唯一未在本环境完成：浏览器内肉眼验证
我已验证到"bundle 语法合法 + 加载器模拟注册/渲染成功 + web 启动正常"，但**真正在浏览器里看到这张卡片**需要你
打开 `http://127.0.0.1:3080` 的 Settings → Plugins 页确认（本 session 无浏览器）。若有问题，多半在槽契约/组件样式细节，
改 `client/lib/index.js` 即可（client bundle 改动**只需浏览器刷新重 hash**，无需重启 server）。

## 手工改/联调提示
- 客户端 bundle 是**手写单文件** `client/lib/index.js`（配套的 `client/src/index.ts` 是同一逻辑的 TS 阅读版）。想改行为直接编辑 `client/lib/index.js`，改完**刷新浏览器**即生效（`dsh-client-modules` 会重新 hash/加载）。
- **关键约束（容易踩）**：`__ModuleLoader__.load({ id })` 的 `id` 必须等于 package.json 的 `name`（裸包名），
  不是 `…/client` 也不是任何子路径；`exports.inject` 只列 bundle 实际用到的服务（`slots`、`connection`、`settingsScope`）；
  卡片注册走 `ctx.slots.inject("settings.plugin.item", () => ctx.slots.register({ name, id, order, locale }, Comp))` 惯例。
- 改完 bundle 跑一遍 `node client/verify-loader.mjs`（回归防护，直接对应用户遇到的 loader 报错）。
- 若日后要正式走 web 构建管线，`client/src/index.ts` 可供 `tsdown` 使用（但需 DSH 的 tsdown.client 输出配置）。

## 关键约束（别忘）
只要 package.json 还带着 `dsh.client`，就必须保证 `client/lib/index.js` 存在，否则 `dsh web` 启动失败。当前文件已存在，正常。
