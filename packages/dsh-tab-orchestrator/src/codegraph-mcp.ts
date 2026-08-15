/**
 * Native CodeGraph MCP mounting — the "let DSH adapt CodeGraph" path.
 *
 * Instead of the adaptive per-cwd `codegraph_*` tools (which spawn a fresh
 * `codegraph serve --mcp` child per call, see `codegraph.ts`), this mounts
 * `@deepseek-ai/dsh-mcp-client` for each configured *fixed* project. DSH then
 * owns the child-process lifecycle (spawn, credential-scrubbed env, bounded
 * reconnect, per-call timeout) and auto-registers the server's tools on
 * `ctx.tools` under `mcp__<serverName>__<rawName>` (e.g. `codegraph_search`
 * becomes `mcp__codegraph__codegraph_search`).
 *
 * Use one mount per project you want always-on native MCP. For "follow the
 * agent's current working directory" queries, keep the adaptive `codegraph_*`
 * tools from `./codegraph.js` (drive them with the `codegraphEnabled` toggle).
 */

import type { Context } from "@deepseek-ai/cordis";
import * as dshMcpClient from "@deepseek-ai/dsh-mcp-client";
import type { ConfigValue, McpServerConfig } from "./config.js";
import type { LiveSettings } from "./settings.js";

/**
 * Register a native MCP connection for each configured `codegraph.mcpServers`
 * entry. Returns a disposer. Errors in one server are isolated so the rest of
 * the bundle still loads.
 */
export function registerCodegraphMcp(ctx: Context, cfg: ConfigValue): () => void {
  const servers: McpServerConfig[] = cfg.mcpServers ?? [];
  const disposers: Array<() => void> = [];

  if (servers.length === 0) return () => {};

  for (const server of servers) {
    try {
      // The dsh-mcp-client plugin config type (StdioConfig | StreamableHttpConfig).
      const config: Parameters<typeof dshMcpClient.apply>[1] = {
        transport: "stdio",
        serverName: server.serverName,
        command: server.command ?? "codegraph",
        args: ["serve", "--mcp", "--path", server.projectPath],
        env: {},
        cwd: server.projectPath,
        toolCallTimeoutMs: server.toolCallTimeoutMs ?? 20_000,
        failOnStartupError: server.failOnStartupError ?? false,
      };
      const fiber = ctx.plugin(dshMcpClient as typeof dshMcpClient, config);
      // The fiber is a PromiseLike; keep boot non-blocking, surface real startup
      // failures when the user opted into failOnStartupError.
      if (server.failOnStartupError) {
        void Promise.resolve(fiber).then(
          () => {},
          (err: unknown) => {
            console.error(
              `[tab-orchestrator] mcp-client(${server.serverName}) failed to start:`,
              err instanceof Error ? err.message : err,
            );
          },
        );
      }
      disposers.push(() => {
        try {
          void Promise.resolve(fiber).then(
            (f) => {
              void Promise.resolve(f.dispose()).catch(() => {});
            },
            () => {
              /* never started — nothing to dispose */
            },
          );
        } catch {
          /* ignore */
        }
      });
    } catch (err) {
      console.error(
        `[tab-orchestrator] failed to mount mcp-client(${server.serverName}):`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  return () => {
    for (const d of disposers) {
      try {
        d();
      } catch {
        /* ignore teardown errors */
      }
    }
  };
}

/** State snapshot for `/codegraph` output (which servers are configured). */
export function codegraphMcpSummary(cfg: ConfigValue): string {
  const servers: McpServerConfig[] = cfg.mcpServers ?? [];
  if (servers.length === 0) {
    return "原生 MCP：未配置（codegraph.mcpServers 为空）。";
  }
  return (
    "原生 MCP（工具名 mcp__<serverName>__*）：\n" +
    servers
      .map(
        (s) =>
          `  - ${s.serverName}: ${s.projectPath} (command=${s.command ?? "codegraph"}, timeout=${s.toolCallTimeoutMs ?? 20000}ms)`,
      )
      .join("\n")
  );
}

/** Combined status text shown by `/codegraph`: adaptive toggle + native servers. */
export function codegraphSummary(cfg: ConfigValue, live: LiveSettings): string {
  const adaptive = live.codegraphEnabled()
    ? "自适应 codegraph_* 工具：已启用（逐调用按 agent 工作目录 spawn）"
    : "自适应 codegraph_* 工具：未启用（settings 里开 tab-orchestrator.codegraphEnabled）";
  return `${adaptive}\n${codegraphMcpSummary(cfg)}`;
}

/**
 * `/codegraph` — show how CodeGraph is wired into this plugin: the adaptive
 * codegraph_* toggle and any native MCP servers.
 */
export function registerCodegraphCommand(ctx: Context, cfg: ConfigValue, live: LiveSettings): () => void {
  return ctx.commands.register({
    name: "codegraph",
    description:
      "Show CodeGraph integration status: adaptive codegraph_* tools (codegraphEnabled) and native MCP servers (mcpServers).",
    handler: () => ({ kind: "success", text: codegraphSummary(cfg, live) }),
  });
}
