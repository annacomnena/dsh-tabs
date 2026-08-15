# 让 `tab-orchestrator` 命名空间可被浏览器 Settings 写入 — 官方通道（免改框架）

## 背景：DSH 的命名空间暴露门禁
DSH 的 Host apiproxy（`@deepseek-ai/dsh-host-apiproxy`）决定**哪些 settings 命名空间允许浏览器经 RPC 读/写**：

```js
function exposedNamespaces() {
  const exposed = modelProviderNamespaces();          // 每个 configurable LLM provider 的 settingsNs
  for (const ns of WEB_SETTINGS_NAMESPACES) exposed.add(ns);      // 硬编码 Web 偏好白名单
  for (const ns of PRODUCT_SETTINGS_NAMESPACES) exposed.add(ns);  // 内置产品命名空间
  return exposed;
}
```

`settings.describe/update/replace/mutate` 四个 RPC 在真正落地前都先查 `exposedNamespaces().has(ns)`。
**第三方插件用 `ctx.settings.register` 注册的命名空间默认不在其中** —— 这才是“插件配置页面”
里第三方卡片写了却 `settings-not-exposed`、checkbox 回弹的真正原因。它与 Plugins 设置页面是否
展示卡片无关（那是 UI 层 slot），它是**安全的读/写边界**。

框架自带的卡片（Bash / Agent-loop / Web-search）能写，是因为它们的命名空间要么在硬编码白名单里、
要么本身就是 configurable provider —— 不是“第三方插件自动可写”。

## 结论：改框架白名单是条死路
早期把 `"tab-orchestrator"` 硬加进 `WEB_SETTINGS_NAMESPACES`（改 npx 缓存里的
`dsh-host-apiproxy/lib/index.js` 与 `lib/types/api-proxy.js`）虽然立刻可用，但 `npx @deepseek-ai/dsh`
升级/清缓存会**覆盖整个文件**，补丁丢失；且侵入依赖内部实现。**已弃用并已回滚**，两个文件已恢复原样。

## 采用：把 `tab-orchestrator` 登记成 configurable LLM provider
`modelProviderNamespaces()` = 所有 `ctx.llm.listConfigurableProviders()` 的 `settingsNs`。所以
插件在 `apply` 里声明一个 configurable provider，把 settingsNs 指到自己的命名空间，就**自动进入
exposedNamespaces()** —— 浏览器对 `tab-orchestrator` 的读/写全部通过，**不用碰任何框架文件，
升级也不受影响**（插件每次起动都重新注册）。

实现（`src/index.ts`，inject 加 `"llm"`，`ctx.llm.registerConfigurableProviders([...])`）：
```ts
ctx.llm.registerConfigurableProviders([
  {
    provider: "tab-orchestrator",
    displayName: "Tab Orchestrator (角色 orchestration 设置)",
    settingsNs: "tab-orchestrator",
    settingsPath: [],            // 整个 section 即 profile
  },
]);
```

### 唯一副作用：Models 页多一行
`configurable provider` 会出现在 Settings→Models 的 provider 列表（`llm.providers` view）里，
显示为一行“未配置 key”的 provider。它**不会**进入模型下拉（模型目录取自 `ctx.llm.listProviders()`
活动的 provider，不含 configurable 目录；`buildModelCatalog` 的 `groups` 只列有模型的组）。
即：无害、只是外观多一行。若未来想藏起来，可把 `displayName` 改得更说明性，或用 `declared` 字段。

## 现状核对（本工作区）
- [x] 回滚框架补丁：`WEB_SETTINGS_NAMESPACES` / `api-proxy.js` 均不再含 `tab-orchestrator`。
- [x] 服务端在 `apply` 里 `ctx.llm.registerConfigurableProviders` 把 settingsNs=`tab-orchestrator` 暴露。
- [x] 客户端 bundle 在 Settings→Plugins→configurable 注册 `settings.plugin.item` 卡片，绑定该命名空间并写盘。

## 无需改的
- 服务端 schema（`z.boolean()` 等）与客户端 `scope.set("wikiEnabled", bool)` / `scope.set("models", {...})`
  的写路径本身没错；缺的只是“这个命名空间被算作 exposed”，现已通过 configurable provider 补上。
