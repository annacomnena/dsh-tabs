/**
 * `codegraph` — structural codebase intelligence for DSH, ported from
 * `@vndv/pi-codegraph` (itself a thin wrapper over CodeGraph
 * [`@colbymchenry/codegraph`](https://github.com/colbymchenry/codegraph)).
 *
 * CodeGraph indexes a project with tree-sitter into `.codegraph/` (built once per
 * project with `codegraph init`), then a local `codegraph serve --mcp --path <dir>`
 * process answers structural queries: symbol search, callers/callees, impact radius,
 * dependency impact, files and relationships. This module registers the same eight
 * `codegraph_*` tools as the pi extension, but through DSH's own `ctx.tools.register(
 * defineTool(...))` API.
 *
 * ## How a call works (identical to pi-codegraph)
 *
 * ```
 * agent -> codegraph_<tool> (ctx.tools) -> spawned `codegraph serve --mcp --path <proj>`
 *   -> MCP initialize / tools/call over JSON-RPC 2.0 (newline-delimited on stdio)
 *   -> .codegraph/codegraph.db in the project -> structured text back to the agent
 * ```
 *
 * The `codegraph` CLI must be on `PATH` (typically
 * `npm i -g @colbymchenry/codegraph`) and the target project must be already
 * initialized (`cd <proj> && codegraph init`). On Windows the child is launched
 * through PowerShell command discovery so npm/Scoop shims are found.
 *
 * This feature is opt-in via the `tab-orchestrator.codegraphEnabled` setting (off by
 * default), mirroring the `wikiEnabled` pattern.
 */

import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import {
  defineTool,
  type ParameterSchemaSpec,
  type ToolRunContext,
} from "@deepseek-ai/dsh-tools";
import type { LiveSettings } from "./settings.js";

/* -------------------------------------------------------------------------- *
 * Tool parameter schema (DSH's strict dsh-tools JSON-Schema dialect). Mirrors
 * pi-codegraph's Type.Object() declarations.
 * -------------------------------------------------------------------------- */

type ToolParam = NonNullable<ParameterSchemaSpec[string]>;

const projectPathParam: ToolParam = {
  type: "string",
  description: "Path to a different project with .codegraph/ initialized. Defaults to the current workspace.",
};

const kindParam: ToolParam = {
  type: "string",
  enum: ["function", "method", "class", "interface", "type", "variable", "route", "component"],
  description: "Restrict the symbol kind.",
};

interface NamedTool {
  name: string;
  label: string;
  description: string;
  parameters: ParameterSchemaSpec;
}

/** Tool definitions that reach the MCP server (per tool below). */
const ToolDefinitions: ReadonlyArray<NamedTool> = [
  {
    name: "codegraph_search",
    label: "CodeGraph Search",
    description: "Quick symbol search by name. Returns locations only.",
    parameters: {
      query: { type: "string", required: true, description: "Symbol name or partial name." },
      kind: kindParam,
      limit: { type: "integer", default: 10 },
      projectPath: projectPathParam,
    },
  },
  {
    name: "codegraph_callers",
    label: "CodeGraph Callers",
    description: "Find all functions or methods that call a specific symbol.",
    parameters: {
      symbol: { type: "string", required: true },
      limit: { type: "integer", default: 20 },
      projectPath: projectPathParam,
    },
  },
  {
    name: "codegraph_callees",
    label: "CodeGraph Callees",
    description: "Find all functions or methods that a specific symbol calls.",
    parameters: {
      symbol: { type: "string", required: true },
      limit: { type: "integer", default: 20 },
      projectPath: projectPathParam,
    },
  },
  {
    name: "codegraph_impact",
    label: "CodeGraph Impact",
    description: "Analyze the impact radius of changing a symbol.",
    parameters: {
      symbol: { type: "string", required: true },
      depth: { type: "integer", default: 2 },
      projectPath: projectPathParam,
    },
  },
  {
    name: "codegraph_explore",
    label: "CodeGraph Explore",
    description: "Return source for several related symbols grouped by file.",
    parameters: {
      query: { type: "string", required: true, description: "Specific symbols, files, or code terms to explore." },
      maxFiles: { type: "integer", default: 12 },
      projectPath: projectPathParam,
    },
  },
  {
    name: "codegraph_node",
    label: "CodeGraph Node",
    description: "Get one symbol's details plus callers and callees trail.",
    parameters: {
      symbol: { type: "string", required: true },
      includeCode: { type: "boolean", default: false },
      projectPath: projectPathParam,
    },
  },
  {
    name: "codegraph_status",
    label: "CodeGraph Status",
    description: "Get CodeGraph index status.",
    parameters: {
      projectPath: projectPathParam,
    },
  },
  {
    name: "codegraph_files",
    label: "CodeGraph Files",
    description: "Get project file structure from the CodeGraph index.",
    parameters: {
      path: { type: "string", description: "Root-relative POSIX prefix (e.g. \"src/components\")." },
      pattern: { type: "string" },
      format: { type: "string", enum: ["tree", "flat", "grouped"], default: "tree" },
      includeMetadata: { type: "boolean", default: true },
      maxDepth: { type: "integer" },
      projectPath: projectPathParam,
    },
  },
];

export const codegraphToolNames = ToolDefinitions.map((t) => t.name);

const codegraphToolsDisabledHint =
  "请在 DSH 设置里开启 `tab-orchestrator.codegraphEnabled`，并在目标项目里先 `cd <proj> && codegraph init`（需全局装 `npm i -g @colbymchenry/codegraph`）。";

/* -------------------------------------------------------------------------- *
 * Child-process JSON-RPC 2.0 (MCP over stdio) client.
 * -------------------------------------------------------------------------- */

const MaxDiagnosticLength = 1000;
export const SessionTimeoutMs = 20_000;

type JsonRpcRequest = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** Non-Windows direct spawn; Windows uses PowerShell so npm/Scoop shims resolve. */
const WindowsCodeGraphLaunchScript = [
  "& {",
  "param([string]$ProjectPath)",
  "$ErrorActionPreference = 'Stop';",
  "$cmd = Get-Command codegraph -CommandType Application -ErrorAction Stop | Select-Object -First 1;",
  "if (-not $cmd) { throw 'codegraph command not found'; }",
  "& $cmd.Source serve --mcp --path $ProjectPath;",
  "exit $LASTEXITCODE;",
  "}",
].join(" ");

function spawnCodeGraphServer(cwd: string) {
  if (process.platform !== "win32") {
    return spawn("codegraph", ["serve", "--mcp", "--path", cwd], {
      cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }
  return spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WindowsCodeGraphLaunchScript, cwd],
    { cwd, env: process.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
}

function normalizeWindowsPath(inputPath: string): string {
  let normalized = inputPath.trim();
  if (process.platform !== "win32") return normalized;

  const wsl = normalized.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
  if (wsl) normalized = `${wsl[1].toUpperCase()}:\\${wsl[2].replace(/\//g, "\\")}`;
  const gitBash = normalized.match(/^\/([a-zA-Z])\/(.*)$/);
  if (gitBash) normalized = `${gitBash[1].toUpperCase()}:\\${gitBash[2].replace(/\//g, "\\")}`;

  return normalized;
}

async function resolveProjectCwd(projectPath: string | undefined, workspaceCwd: string): Promise<string> {
  const cwd = normalizeWindowsPath(projectPath || workspaceCwd);
  if (!path.isAbsolute(cwd)) throw new Error("CodeGraph projectPath must be an absolute path.");

  let info;
  try {
    info = await stat(cwd);
  } catch {
    throw new Error("CodeGraph projectPath does not exist or is not accessible.");
  }
  if (!info.isDirectory()) throw new Error("CodeGraph projectPath must point to a directory.");
  return cwd;
}

/** Strip ANSI + redact obvious secrets from a diagnostic string (keeps errors model-safe). */
function sanitizeDiagnostic(value: string): string {
  const withoutAnsi = value.replace(/\u001b\[[0-9;]*m/g, "");
  const redacted = withoutAnsi
    .replace(/\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|APIKEY|AUTH)[A-Z0-9_]*=)\S+/gi, "$1[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/--(?:token|secret|password|api-key|apikey|otp)(?:=|\s+)\S+/gi, "--[redacted]");
  return redacted.length > MaxDiagnosticLength ? `${redacted.slice(0, MaxDiagnosticLength)}...` : redacted;
}

async function withCodeGraphMcp<T>(
  projectPath: string | undefined,
  workspaceCwd: string,
  signal: AbortSignal | undefined,
  fn: (request: JsonRpcRequest) => Promise<T>,
): Promise<T> {
  const cwd = await resolveProjectCwd(projectPath, workspaceCwd);
  const child = spawnCodeGraphServer(cwd);

  const session = runJsonRpcSession(child, cwd, signal, fn);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const onAbortClearTimer = () => clearTimeout(timer);
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      if (!child.killed) child.kill();
      reject(
        new Error(
          "CodeGraph MCP session timed out after " +
            SessionTimeoutMs +
            "ms. Try running \"codegraph unlock\" in the project directory, then retry.",
        ),
      );
    }, SessionTimeoutMs);
    signal?.addEventListener("abort", onAbortClearTimer, { once: true });
  });

  void session.catch(() => {});
  void timeout.catch(() => {});
  return Promise.race([session, timeout]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbortClearTimer);
  });
}

async function runJsonRpcSession<T>(
  child: ReturnType<typeof spawn>,
  cwd: string,
  signal: AbortSignal | undefined,
  fn: (request: JsonRpcRequest) => Promise<T>,
): Promise<T> {
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  const stderr = { value: "" };
  const cleanup = () => cleanupJsonRpcChild(child, pending);
  const onAbort = () => cleanup();

  signal?.addEventListener("abort", onAbort, { once: true });
  attachJsonRpcHandlers(child, pending, stderr);

  try {
    const sendRequest = createJsonRpcRequestSender(child, pending);
    await initializeJsonRpcSession(cwd, sendRequest, sendJsonRpcNotification.bind(undefined, child));
    return await fn(sendRequest);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    cleanup();
  }
}

function cleanupJsonRpcChild(
  child: ReturnType<typeof spawn>,
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>,
): void {
  for (const entry of pending.values()) entry.reject(new Error("CodeGraph MCP process closed before responding."));
  pending.clear();
  if (!child.killed) child.kill();
}

function attachJsonRpcHandlers(
  child: ReturnType<typeof spawn>,
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>,
  stderr: { value: string },
): void {
  const stdout = { value: "" };

  child.stdout?.on("data", (chunk) => {
    stdout.value += chunk.toString("utf-8");
    let nl: number;
    while ((nl = stdout.value.indexOf("\n")) !== -1) {
      const line = stdout.value.slice(0, nl).trim();
      stdout.value = stdout.value.slice(nl + 1);
      if (line) resolveJsonRpcLine(line, pending);
    }
  });
  child.stderr?.on("data", (chunk) => {
    stderr.value += chunk.toString("utf-8");
  });
  child.on("error", (err) => {
    for (const entry of pending.values()) entry.reject(err);
    pending.clear();
  });
  child.on("exit", (code) => {
    if (pending.size === 0) return;
    const diagnostic = sanitizeDiagnostic(stderr.value.trim());
    const msg = diagnostic || `CodeGraph MCP process exited with code ${code}`;
    for (const entry of pending.values()) entry.reject(new Error(msg));
    pending.clear();
  });
}

function resolveJsonRpcLine(
  line: string,
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>,
): void {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg?.id === undefined || !pending.has(msg.id)) return;
  const { resolve, reject } = pending.get(msg.id)!;
  pending.delete(msg.id);
  if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
  else resolve(msg.result);
}

function createJsonRpcRequestSender(
  child: ReturnType<typeof spawn>,
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>,
): JsonRpcRequest {
  let nextId = 1;
  return (method, params) => {
    const id = nextId++;
    const payload = { jsonrpc: "2.0", id, method, params };
    const promise = new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject });
    });
    child.stdin?.write(`${JSON.stringify(payload)}\n`);
    return promise;
  };
}

function sendJsonRpcNotification(child: ReturnType<typeof spawn>, method: string, params: Record<string, unknown>): void {
  child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
}

async function initializeJsonRpcSession(
  cwd: string,
  sendRequest: JsonRpcRequest,
  sendNotification: (method: string, params: Record<string, unknown>) => void,
): Promise<void> {
  const rootUri = pathToFileURL(cwd).href;
  await sendRequest("initialize", {
    protocolVersion: "2024-11-05",
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: cwd.split(/[\\/]/).pop() || cwd }],
    capabilities: {},
    clientInfo: { name: "dsh-tab-orchestrator", version: "0.1.0" },
  });
  sendNotification("initialized", {});
}

/* -------------------------------------------------------------------------- *
 * Per-tool argument normalization + the actual MCP tool call.
 * -------------------------------------------------------------------------- */

function normalizeFilesPath(inputPath: string | undefined, projectCwd: string): string | undefined {
  if (typeof inputPath !== "string" || inputPath.trim() === "") return undefined;
  const trimmed = inputPath.trim();
  let expanded = trimmed;
  if (expanded === "~" || expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    expanded = path.join(os.homedir(), expanded.slice(1));
  }
  if (projectCwd && path.isAbsolute(expanded)) {
    const relative = path.relative(projectCwd, expanded);
    if (relative === "") return undefined;
    if (!relative.startsWith("..") && !path.isAbsolute(relative)) {
      return relative.split(path.sep).join("/");
    }
  }
  return trimmed.split(path.sep).join("/");
}

const EmptyFilesMarker = "No files found matching the criteria.";

function annotateFilesResult(resultText: string, originalPath?: string): string {
  if (!originalPath || !resultText.includes(EmptyFilesMarker)) return resultText;
  return (
    `${resultText}\n\nHint: codegraph_files interprets "path" as a root-relative POSIX prefix ` +
    `(e.g. "src/components"). The filter "${originalPath}" did not match any indexed path.`
  );
}

interface CoreArgs {
  projectPath?: string;
  path?: string;
}

async function callCodeGraphTool(
  name: string,
  rawParams: Record<string, unknown> | undefined,
  workspaceCwd: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  const params = (rawParams ?? {}) as CoreArgs;

  let args = { ...params };
  if (name === "codegraph_files") {
    const projectPath = typeof params.projectPath === "string" ? params.projectPath : undefined;
    const projectCwd = await resolveProjectCwd(projectPath, workspaceCwd);
    const originalFilesPath = typeof params.path === "string" ? params.path : undefined;
    const normalizedPath = normalizeFilesPath(originalFilesPath, projectCwd);
    if (normalizedPath === undefined) delete args.path;
    else args.path = normalizedPath;

    const resultText = await sendToolsCall(name, args, workspaceCwd, signal);
    return annotateFilesResult(resultText, originalFilesPath);
  }

  return sendToolsCall(name, args, workspaceCwd, signal);
}

async function sendToolsCall(
  name: string,
  args: Record<string, unknown>,
  workspaceCwd: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  const projectPath =
    typeof args.projectPath === "string" && args.projectPath?.trim() !== "" ? args.projectPath : undefined;
  delete args.projectPath;

  const result = await withCodeGraphMcp(projectPath, workspaceCwd, signal, (request) =>
    request("tools/call", { name, arguments: args }),
  );

  const content = (result as { content?: Array<{ type?: string; text?: unknown }> })?.content ?? [];
  const text = content
    .filter((part) => part?.type === "text")
    .map((part) => String(part.text ?? ""))
    .join("\n");

  if ((result as { isError?: unknown })?.isError) throw new Error(text || "CodeGraph tool failed.");
  return text || JSON.stringify(result);
}

/* -------------------------------------------------------------------------- *
 * DSH registration.
 * -------------------------------------------------------------------------- */

/** Best-effort workspace/cwd resolution from the executing agent's session. */
function workspaceOf(exec: ToolRunContext): string | undefined {
  const agent = exec.agent as unknown as { session?: { header?: { cwd?: string } } } | undefined;
  return agent?.session?.header?.cwd;
}

/**
 * Register the eight `codegraph_*` tools. Each dispatches one `tools/call` to a
 * freshly spawned `codegraph serve --mcp` process for the target project.
 * Returns a disposer.
 */
export function registerCodegraphTools(ctx: Context, live: LiveSettings): () => void {
  const disposers: Array<() => void> = [];

  for (const def of ToolDefinitions) {
    disposers.push(
      ctx.tools.register(
        defineTool({
          name: def.name,
          description: `${def.description} Backed by the local CodeGraph index (.codegraph). ` +
            "Use for architecture, flow, where-is-symbol, impact, and codebase navigation " +
            "questions BEFORE falling back to grep/read. " +
            `Requires the \`tab-orchestrator.codegraphEnabled\` setting (off by default).`,
          parameters: def.parameters,
          output: {
            schema: {
              type: "object",
              additionalProperties: false,
              properties: {
                text: { type: "string", required: true },
                isError: { type: "boolean" },
              },
            },
            render: (_args, value) => {
              const v = value as { text: string; isError?: boolean };
              return [{ type: "text", text: v.text }];
            },
          },
          async execute(args, exec) {
            if (!live.codegraphEnabled()) {
              return {
                text: `codegraph 未启用。${codegraphToolsDisabledHint}`,
                isError: true,
              };
            }
            const cwd = workspaceOf(exec) || process.cwd();
            try {
              const text = await callCodeGraphTool(def.name, args as Record<string, unknown> | undefined, cwd, exec.signal);
              return { text, isError: false };
            } catch (err) {
              return {
                text: `[${def.name}] ${err instanceof Error ? err.message : String(err)}`,
                isError: true,
              };
            }
          },
          presentCall: (args) => ({
            card: "generic",
            title: def.label,
            kind: "other",
            rawInput: args as { symbol?: string; query?: string },
          }),
        }),
      ),
    );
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
