# dsh-tab-orchestrator

Tab orchestrator for the [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness),
ported from the `pi-subagents-win` extension. Runs the project-manager + role-agent workflow
(search → plan → review → implement → review → Wiki wrap-up) that pi-subagents-win is known for,
re-expressed over DSH's native subagent / tool / command / skill seams instead of a bespoke
pi child-process spawner.

> See [`docs/PORTING-ANALYSIS.md`](../../docs/PORTING-ANALYSIS.md) at the workspace root for the
> full pi→DSH module-by-module mapping and the decisions behind this port.

## What you get

- **`role_subagent` tool** — delegate a step to a role agent, single call or parallel `tasks[]`.
  Each role runs its configured default model plus a retryable-failure fallback chain; a
  USAGE_CAP surfaces as `[subagent-failure kind=USAGE_CAP]` so the orchestrator switches the
  session model instead of retrying the same model.
- **Role agents** (`agents/*.md`): `searcher`, `planner`, `plan-reviewer`, `implementer`,
  `code-reviewer`, `consultant`.
- **`workflow-orchestrator` skill** — the PM discipline ("delegate, don't do it yourself") with
  full / research / execute modes and the strict Wiki discipline.
- **Commands** — `/role-agents`, `/role-models`, `/provenance` (who spawned what), `/notify`.
- **Windows toasts** (`sendWindowsToast`, pure PowerShell — directly reusable).
- **CodeGraph structural tools** (`codegraph_*`) — ported from
  [`@vndv/pi-codegraph`](https://www.npmjs.com/package/@vndv/pi-codegraph). Eight tools
  (`codegraph_search`, `codegraph_node`, `codegraph_callers`, `codegraph_callees`,
  `codegraph_impact`, `codegraph_explore`, `codegraph_files`, `codegraph_status`) answer
  architecture / flow / where-is-symbol / impact questions from a project's local
  `.codegraph` index **before** falling back to grep/read. Opt-in via
  `tab-orchestrator.codegraphEnabled` (off by default). Two ways to wire it:
  - **adaptive** — per-call spawn following the agent's cwd, bare `codegraph_search` names
    (`src/codegraph.ts`);
  - **native MCP** — `codegraph.mcpServers` mounts `@deepseek-ai/dsh-mcp-client` so DSH manages
    a fixed project's child/reconnect/tool-sync as `mcp__<serverName>__*` (`src/codegraph-mcp.ts`).
  See `docs/CODEGRAPH.md`.

## Install into a DSH profile

This package is a **bundle**: its `package.json` declares `dsh.bundle.patch → cordis.patch.yml`,
so `dsh plugin` auto-appends it to the profile's `dsh.profile.bundles` and mounts it as a layer.

```bash
# from the workspace root
cd packages/dsh-tab-orchestrator
npm install          # or pnpm install — pulls devDeps for the typecheck/build
npm run build        # tsc → lib/*.js + lib/*.d.ts

# mount into the active web profile (runs pnpm in the profile dir, then reconciles bundles)
dsh plugin --profile web add "$PWD"
```

Then restart / reload the `dsh web` profile and the new tool, commands, and skill appear.

> **Done on 2026-08 (this repo):** the bundle is installed into `dsh.profile.bundles`
> (`@local/dsh-tab-orchestrator`) and its `cordis.patch.yml` composes cleanly into the profile
> (verified via `dsh web --dump-config`). A fresh `dsh web` instance boots with **no plugin
> load errors**, so `apply()` and all registrations succeeded. Because a running `dsh web`
> server does not hot-load server-side Cordis plugins, the already-running instance needs a
> reload/restart to pick them up.

### Config

Edit `cordis.patch.yml` (per-role `models`, `fallbackModels`, `labels`, `notifications`), or the
profile-level `cordis.patch.yml` to override this bundle's row by id (`tab-orchestrator`). Example:

```yaml
- update:
    - id: tab-orchestrator
      config:
        models:
          searcher: opencode-go/deepseek-v4-flash
        fallbackModels:
          searcher: [opencode-go/gemini-3.7-flash-high]
        wikiEnabled: false
        codegraphEnabled: true   # adaptive codegraph_* tools
        # mcpServers:            # native-MCP fixed-project servers (see docs/CODEGRAPH.md)
        #   - serverName: codegraph
        #     projectPath: C:/path/to/project
```

Model refs use DSH's canonical `provider/model` form; empty = let the harness default pick.

### CodeGraph prerequisites

Both modes need the same three things (same as pi-codegraph):

```bash
npm i -g @colbymchenry/codegraph   # the CLI must be on PATH
cd /path/to/project && codegraph init   # build the project's .codegraph/ index (once)
```

- **adaptive** (`codegraphEnabled: true`): each tool call spawns
  `codegraph serve --mcp --path <agent cwd>` (JSON-RPC over stdio) and issues an MCP
  `tools/call` — same as the pi extension; bare `codegraph_search` names.
- **native MCP** (`mcpServers`): `ctx.plugin(@deepseek-ai/dsh-mcp-client, …)` so DSH owns
  spawn/reconnect/tool-sync for a fixed project; tools surface as `mcp__codegraph__*`.

Both can run at once. `/codegraph` shows current status. See `docs/CODEGRAPH.md`.

## Development

```bash
npm run typecheck   # tsc --noEmit (resolves @deepseek-ai/* from the active profile node_modules)
npm run build
```

The `tsconfig.json` resolves `@deepseek-ai/*` to `../../.dsh/profiles/node_modules/@deepseek-ai/*`
for local typechecking; when the package is installed under a profile it resolves naturally.

## Layout

```
cordis.patch.yml       bundle patch inserting the plugin row
src/index.ts           Cordis plugin { name, inject, Config, apply }
src/config.ts          Config schema + resolved RoleModelConfig helper
src/roles.ts           discover agents/*.md (frontmatter + body)
src/classify.ts        ported classifyModelFailure (pure)
src/dispatch.ts        role_subagent tool over ctx.subagents
src/codegraph.ts       codegraph_* tools (MCP-over-stdio client) + registry
src/codegraph-mcp.ts   native-MCP mount (ctx.plugin @deepseek-ai/dsh-mcp-client) + /codegraph
src/codegraph-skill.ts codegraph guidance skill (pi before_agent_start, re-homed)
src/commands.ts        /role-agents /role-models /provenance /notify
src/provenance.ts      JSONL provenance ledger
src/notify.ts          Windows toasts (pure PowerShell)
agents/*.md            6 role prompts (DSH-adapted)
skills/workflow-orchestrator/SKILL.md
```
