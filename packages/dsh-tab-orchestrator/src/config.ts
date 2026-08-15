/**
 * Plugin configuration (schemastery) + a resolved helper type handed to the tool
 * and command registrations. Mirrors pi-subagents-win's config.json sections:
 * models / fallbackModels / labels / notifications.
 */

import z from "@deepseek-ai/schemastery";
import { discoverRoles, type RoleDef } from "./roles.js";

export const DEFAULT_ROLES = [
  "searcher",
  "planner",
  "plan-reviewer",
  "implementer",
  "code-reviewer",
  "consultant",
];

/**
 * One native MCP server backing a fixed project. Mounted through
 * `@deepseek-ai/dsh-mcp-client` (DSH spawns/reconnects the `codegraph serve
 * --mcp` child and registers its tools as `mcp__<serverName>__*`).
 */
export const McpServerSchema = z.object({
  /** Unique local namespace ([A-Za-z0-9_-]{1,32}); e.g. "codegraph". */
  serverName: z.string(),
  /** Fixed project directory that was `codegraph init`-ed. */
  projectPath: z.string(),
  /** Executable to launch; `codegraph` must be on PATH. */
  command: z.string().default("codegraph"),
  /** Per-tool-call timeout in ms. */
  toolCallTimeoutMs: z.number().default(20_000),
  /** Fail plugin boot if the initial connection/sync fails. */
  failOnStartupError: z.boolean().default(false),
});

export type McpServerConfig = {
  serverName: string;
  projectPath: string;
  command?: string;
  toolCallTimeoutMs?: number;
  failOnStartupError?: boolean;
};

export const Config = z
  .object({
    models: z.dict(z.string()),
    fallbackModels: z.dict(z.array(z.string())),
    labels: z.dict(z.string()),
    notifications: z.boolean(),
    wikiEnabled: z.boolean(),
    codegraphEnabled: z.boolean(),
    /** Native codegraph MCP servers (fixed projects). Empty = native path off. */
    mcpServers: z.array(McpServerSchema).default([]),
  })
  .default({
    models: {},
    fallbackModels: {},
    labels: {},
    notifications: true,
    wikiEnabled: false,
    codegraphEnabled: false,
    mcpServers: [],
  });

export type ConfigValue = {
  models?: Record<string, string>;
  fallbackModels?: Record<string, string[]>;
  labels?: Record<string, string>;
  notifications?: boolean;
  wikiEnabled?: boolean;
  codegraphEnabled?: boolean;
  mcpServers?: McpServerConfig[];
};

/** Resolved, role-aware view used by the tool and command registrations. */
export class RoleModelConfig {
  readonly roleNames: string[];
  private readonly roles: Map<string, RoleDef>;

  constructor(
    readonly models: Record<string, string>,
    readonly fallbackModels: Record<string, string[]>,
    readonly labels: Record<string, string>,
    readonly notifications: boolean,
    roles: RoleDef[] | "discover" = "discover",
  ) {
    if (roles === "discover") roles = discoverRoles();
    this.roles = new Map(roles.map((r) => [r.name, r]));
    // Effective role set = roles present in agents/, union any configured model key.
    this.roleNames = [...new Set([...this.roles.keys(), ...Object.keys(models)])].sort();
  }

  static fromConfig(cfg: ConfigValue): RoleModelConfig {
    return new RoleModelConfig(
      cfg.models ?? {},
      cfg.fallbackModels ?? {},
      cfg.labels ?? {},
      cfg.notifications !== false,
    );
  }

  bodyFor(role?: string): string | undefined {
    if (!role) return undefined;
    return this.roles.get(role)?.body;
  }

  descriptionFor(role: string): string | undefined {
    return this.roles.get(role)?.description;
  }

  labelFor(role: string, fallback = role): string {
    return this.labels[role] ?? fallback;
  }

  defaultModelFor(role: string): string | undefined {
    const r = this.roles.get(role);
    return this.models[role] || r?.frontmatterModel || undefined;
  }
}
