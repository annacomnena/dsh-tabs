/**
 * `wiki-nav` — lightweight project Wiki navigation for DSH, modeled on pi's wiki-nav.
 *
 * Operates on a repo's `Wiki/` directory (defaults to the workspace root, `<cwd>/Wiki/`).
 * Actions:
 *   - `tree [--depth N]`  — print the wiki file tree grouped by subdirectory.
 *   - `find <keyword>`    — locate pages whose title/id/tags/filename match.
 *   - `around <id>`       — show a page's parents/siblings/children (simple flat listing).
 *   - `rebuild`           — regenerate `Wiki/_navigation.json` from Wiki/*.md.
 *
 * This is a focused, self-contained navigation tool (no embedder). Semantic terms are a
 * separate concern (pi's wiki-semantic needed an embedder; omitted here).
 */

import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolRunContext } from "@deepseek-ai/dsh-tools";
import type { LiveSettings } from "./settings.js";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

interface WikiPage {
  id: string;
  file: string; // relative to wiki root
  title: string;
  tags: string[];
  status?: string;
}

export function defaultWikiDir(cwd: string): string {
  return join(cwd, "Wiki");
}

function scanDir(root: string, dir = ""): string[] {
  const out: string[] = [];
  const abs = dir ? join(root, dir) : root;
  if (!existsSync(abs)) return out;
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...scanDir(root, rel));
    else if (e.isFile() && e.name.endsWith(".md") && !e.name.startsWith("_")) out.push(rel);
  }
  return out;
}

function parseFm(md: string): { fm: Record<string, unknown>; body: string } {
  if (!md.startsWith("---")) return { fm: {}, body: md };
  const lines = md.split(/\r?\n/);
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end === -1) return { fm: {}, body: md };
  const fm: Record<string, unknown> = {};
  for (const line of lines.slice(1, end)) {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (m) fm[m[1]] = String(m[2]).trim();
  }
  return { fm, body: lines.slice(end + 1).join("\n") };
}

function collectPages(root: string): { pages: WikiPage[]; error?: string } {
  if (!existsSync(root)) return { pages: [], error: `Wiki dir not found: ${root}` };
  const pages: WikiPage[] = [];
  for (const file of scanDir(root)) {
    const abs = join(root, file);
    try {
      const raw = readFileSync(abs, "utf8");
      const { fm } = parseFm(raw);
      const id = (fm.id as string) ?? basename(file, ".md");
      const tags = String(fm.tags ?? "")
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      pages.push({ id, file, title: (fm.title as string) ?? basename(file, ".md"), tags, status: fm.status as string });
    } catch {
      /* skip unreadable */
    }
  }
  return { pages };
}

function renderTree(root: string, depth: number): string {
  if (!existsSync(root)) return `Wiki dir not found: ${root}`;
  const maxD = depth > 0 ? depth : Infinity;
  const lines: string[] = [];
  const walk = (dir: string, indent: string, d: number) => {
    if (statSync(dir).isFile()) {
      lines.push(`${indent}${basename(dir)}`);
      return;
    }
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    if (d > maxD) return;
    for (const e of entries) {
      if (e.name.startsWith("_")) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        lines.push(`${indent}${e.name}/`);
        walk(full, indent + "  ", d + 1);
      } else if (e.isFile() && e.name.endsWith(".md")) {
        lines.push(`${indent}${e.name}`);
      }
    }
  };
  walk(root, "", 0);
  return lines.join("\n") || "(empty Wiki)";
}

export function registerWikiNavTool(ctx: Context, live: LiveSettings): () => void {
  return ctx.tools.register(
    defineTool({
      name: "wiki_nav",
      description:
        "Navigate a project Wiki/ directory. Actions: { action: 'tree', depth? } prints the tree; " +
        "{ action: 'find', keyword } locates pages by id/title/tags/filename; " +
        "{ action: 'around', id } shows a page's siblings; " +
        "{ action: 'rebuild' } regenerates Wiki/_navigation.json from Wiki/*.md. " +
        "Wiki defaults to <workspace>/Wiki. Requires the `tab-orchestrator.wikiEnabled` setting (off by default).",
      parameters: {
        action: {
          type: "string",
          required: true,
          enum: ["tree", "find", "around", "rebuild"],
          description: "Navigation action.",
        },
        depth: { type: "integer", description: "For 'tree': depth limit." },
        keyword: { type: "string", description: "For 'find': search keyword." },
        id: { type: "string", description: "For 'around': page id or title." },
        wikiDir: { type: "string", description: "Optional explicit Wiki directory; defaults to <workspace>/Wiki." },
      },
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
        const p = args as unknown as {
          action: string;
          depth?: number;
          keyword?: string;
          id?: string;
          wikiDir?: string;
        };
        const action = (p.action ?? "").trim();
        const cwd = workspaceOf(exec) || process.cwd();
        const wikiDir = (p.wikiDir && p.wikiDir.trim() ? p.wikiDir.trim() : defaultWikiDir(cwd)) as string;

        // Wiki system is opt-in (consumes search/Wiki-verification model credit).
        if (!live.wikiEnabled()) {
          return {
            text: "wiki 系统未启用。请在 DSH 设置里开启 `tab-orchestrator.wikiEnabled`（仅当你有充足的搜索/Wiki 验证模型额度时再开）。",
            isError: true,
          };
        }

        switch (action) {
          case "tree": {
            const depth = Number.isInteger(p.depth) && (p.depth as number) > 0 ? (p.depth as number) : 0;
            return { text: renderTree(wikiDir, depth) };
          }
          case "around": {
            const id = (p.id ?? "").trim();
            const { pages, error } = collectPages(wikiDir);
            if (error) return { text: error, isError: true };
            const hit = pages.find((pg) => pg.id === id || pg.title === id || pg.file.split("/").pop() === `${id}.md`);
            if (!hit) return { text: `no page matching "${id}"`, isError: true };
            const siblings = pages.filter((pg) => dirname(pg.file) === dirname(hit.file) && pg.id !== hit.id);
            return {
              text: `Page: ${hit.title} (${hit.file})${hit.status ? ` · ${hit.status}` : ""}` +
                `\nSiblings:\n` + (siblings.length ? siblings.map((s) => `- ${s.title} (${s.file})`).join("\n") : "(none)"),
            };
          }
          case "find": {
            const kw = (p.keyword ?? "").trim().toLowerCase();
            if (!kw) return { text: "find requires a keyword", isError: true };
            const { pages, error } = collectPages(wikiDir);
            if (error) return { text: error, isError: true };
            const hits = pages.filter(
              (pg) =>
                pg.id.toLowerCase().includes(kw) ||
                pg.title.toLowerCase().includes(kw) ||
                pg.file.toLowerCase().includes(kw) ||
                pg.tags.some((t) => t.toLowerCase().includes(kw)),
            );
            return { text: hits.length ? hits.map((pg) => `- ${pg.title} (${pg.file})${pg.tags.length ? ` #${pg.tags.join(" #")}` : ""}`).join("\n") : "(no matches)" };
          }
          case "rebuild": {
            if (!existsSync(wikiDir)) return { text: `Wiki dir not found: ${wikiDir}`, isError: true };
            const { pages } = collectPages(wikiDir);
            mkdirSync(wikiDir, { recursive: true });
            const nav = { version: 1, builtAt: new Date().toISOString(), pages };
            writeFileSync(join(wikiDir, "_navigation.json"), JSON.stringify(nav, null, 2) + "\n", "utf8");
            return { text: `rebuilt Wiki/_navigation.json (${pages.length} pages)` };
          }
          default:
            return { text: `unknown wiki_nav action: ${action}`, isError: true };
        }
      },
      presentCall: (args) => ({
        card: "generic",
        title: "Wiki navigation",
        kind: "other",
        rawInput: args as { action: string; keyword?: string },
      }),
    }),
  );
}

/** Best-effort workspace/cwd resolution from the executing agent's session. */
function workspaceOf(exec: ToolRunContext): string | undefined {
  const agent = exec.agent as unknown as { session?: { header?: { cwd?: string } } } | undefined;
  return agent?.session?.header?.cwd;
}
