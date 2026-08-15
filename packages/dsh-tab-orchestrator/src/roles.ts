/**
 * Role-agent catalog, adapted from pi-subagents-win `discoverAgents()`.
 *
 * Each role is a Markdown file under <pkg>/agents/*.md with YAML-ish frontmatter
 * (`name`, `description`, `model`/`thinking` optional) and a body = the system
 * prompt injected for a delegation. A role's configured default model (Config) and
 * optional frontmatter model resolve at dispatch time.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface RoleDef {
  name: string;
  description?: string;
  body: string;
  /** Optional model pinned in the role frontmatter (overrides nothing by itself; config wins as the live default). */
  frontmatterModel?: string;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
/** <pkg>/agents — resolves from the source tree when running from src, or lib when built. */
export const AGENTS_DIR = resolve(__dirname, "..", "agents");

export function parseFrontmatter(md: string): { frontmatter: Record<string, unknown>; body: string } {
  if (!md.startsWith("---")) return { frontmatter: {}, body: md };
  const lines = md.split(/\r?\n/);
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end === -1) return { frontmatter: {}, body: md };
  const fm: Record<string, unknown> = {};
  for (const line of lines.slice(1, end)) {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (m) fm[m[1]] = String(m[2]).trim();
  }
  return { frontmatter: fm, body: lines.slice(end + 1).join("\n").trim() };
}

export function discoverRoles(agentsDir = AGENTS_DIR): RoleDef[] {
  if (!existsSync(agentsDir)) return [];
  const roles: RoleDef[] = [];
  const seen = new Set<string>();
  for (const f of readdirSync(agentsDir)) {
    if (!f.endsWith(".md")) continue;
    const content = readFileSync(join(agentsDir, f), "utf8");
    const { frontmatter, body } = parseFrontmatter(content);
    const name = (frontmatter.name as string) ?? basename(f, ".md");
    if (seen.has(name)) continue;
    seen.add(name);
    roles.push({
      name,
      description: frontmatter.description as string | undefined,
      frontmatterModel: frontmatter.model as string | undefined,
      body,
    });
  }
  // Stable order for deterministic tool schema / command output.
  return roles.sort((a, b) => a.name.localeCompare(b.name));
}
