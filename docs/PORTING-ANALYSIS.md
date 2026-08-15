# Porting `pi-subagents-win` to the DeepSeek Harness (DSH)

**Source studied:** `C:\Users\Annacomnena\pi-packages\subagent-win` (pi extension, v0.2.1)
**Target:** DeepSeek Harness (`@deepseek-ai/dsh`, `dsh web` at `http://127.0.0.1:3080`)
**Author of this analysis:** the agent (this conversation)

This document is the result of "研究一下为你自己移植过来" — a research pass that maps every
module of the pi plugin to its DSH equivalent, separates what DSH *already provides natively*
(so we do not reinvent it) from what is genuinely distinctive and worth porting, and lays out a
concrete, build-tested plan for the port. The actual scaffold lives in this repo alongside the doc.

---

## 1. TL;DR

pi-subagents-win is a **role-agent orchestration layer** bolted onto pi's extension API. Porting
it to DSH is **not a line-by-line translation** — pi and DSH are different harnesses:

| | pi | DSH |
|---|---|---|
| Plugin model | `ExtensionAPI`, one factory, `pi.registerTool/registerCommand/on(...)` | Cordis plugins: `{ name, inject, Config, apply(ctx, config) }`, mounted via `cordis.patch.yml` |
| Agent loop | one process, `ctx.modelRegistry`, config per agent | `dsh-agent-loop`, `agent-presets`, per-model settings |
| Subagent transport | plugin spawns a *new `pi --mode json` child process* | native `ctx.subagents` (spawn/fork) + `subagent` tool |
| Background work | plugin bookkeeps async runs in `subagent-runs/` JSON | native `ctx.jobs` + `job_output`/`job_kill` tools |
| TUI | custom TUI widgets (`@earendil-works/pi-tui`) | web GUI (React), client plugins |
| Timers | plugin `set-timer` + scheduler | `cordis-plugin-timer` + `dsh-schedule` (already present) |
| Wiki / skills / goals | wiki-nav tool + bundled skill | native `ctx.skills` + a `Skill` model system (`dsh-tool-skill`), session goals (`goal`) |

**Strategy:** DSH already ships the *delegation, background, skills, goals, web-search, workflow*
primitives. The port should therefore be an **orchestration bundle** that layers the *distinctive*
value on top of DSH's native seam, rather than reimplementing a subagent spawner.

---

## 2. What DSH already provides (no port needed)

Confirmed by reading the installed packages under
`C:\Users\Annacomnena\.dsh\profiles\node_modules\@deepseek-ai\`:

- **Subagents.** `dsh-subagent` (`ctx.subagents`), providers `spawn` + `fork`, exposed to the model
  as the **`subagent`** tool (`dsh-tool-subagent`, `backgroundMode: continuable`) and `subagent_fork`
  (`backgroundMode: one-shot`). Per-instance `agentOptions: { provider?, model?, maxTokens? }`.
  The tool schema, foreground/background/continuable lifecycle, cancellation, settlement notices,
  and the parallel-delegation guidance are all native.
- **Jobs.** `dsh-jobs` (`ctx.jobs`) + `dsh-jobs-local`, `dsh-tool-jobs` (`job_output`, `job_kill`,
  `job_list`), `dsh-tool-subagent-control` (`send_message`, `list_agents`, `interrupt_agent`),
  `dsh-tool-subagent-report` (`report`). This replaces the pi plugin's hand-rolled async run record
  + polling + custom panel.
- **Commands.** `dsh-commands` (`ctx.commands.register`): `{ name, description, input.hint,
  handler(invocation) → {kind:'success'|'error',text} }`, auto-surfaced in the web UI slash menu.
- **Tools.** `dsh-tools` (`ctx.tools.register(defineTool({...}))`) with JSON-Schema parameters,
  `output.schema`/`render`, `presentCall`/`presentResult`, live streaming handling, timeout &
  cancellation via `exec.signal`.
- **Skills.** `dsh-skill` (`ctx.skills.register`/`registerProvider`) + `dsh-skill-filesystem` +
  `dsh-tool-skill`. The current session's `skill` catalog already lists skills and loads them.
- **Goals.** `dsh-goal` + `dsh-command-goal` (`/goal`) + `dsh-tool-goal`. **Replaces** pi's
  `create_goal`/`update_goal` referenced throughout the workflow skill.
- **Plan mode.** `dsh-plan-mode` replaces pi's planning discipline.
- **Workflows.** `dsh-tool-workflow` + `dsh-workflow-worker-thread` (a real orchestration engine —
  beyond what the pi plugin did with prompt-stitched subagents).
- **Timers / schedules.** `cordis-plugin-timer` + `dsh-schedule` are in the base bundle.
- **Search.** `dsh-web` + `dsh-tool-web` (`web_search`/`web_fetch`), close to pi's `searcher` toolset.
- **Ralph / goals / wiki navigation** concepts exist natively or via the user's skills.

**Consequence:** the pi plugin's `subagent-win` tool as a *generic subagent spawner* is **obsolete on
DSH** — use the native `subagent` tool instead. What remains worth porting is the **role/orchestration**
layer, not the transport.

---

## 3. Module-by-module mapping

| pi module | Purpose | DSH port recommendation |
|---|---|---|
| `extensions/index.ts` (~111 KB) | The one `ExtensionAPI` factory: 2 tools, 6 commands, event listeners | Split into a Cordis bundle with dedicated `apply` sections. Tool logic → `ds.role.dispatch` service; commands → `/role-agents` etc. |
| `tools` `subagent-win` | single/parallel/async role delegation + fallback | **Do NOT reimplement transport.** Build a thin **`role_subagent`** tool that wraps `ctx.subagents` per role, applying the model config + fallback policy, returning per-task results. |
| `tools` `launch-tabs` | spawn visible Windows Terminal pi tabs | Environment-specific. DSH is a **single always-on web server**; "tabs" ≈ new DSH sessions. Port **`/launch`** as an orchestration command that tells the model to dispatch parallel `subagent` calls, and/or open a new session. Do not spawn `wt.exe`+a second harness. |
| `/agents` | list role agents | `/role-agents` command (trivial). |
| `/runs` | list async runs | Drop — native `job_list`/subagent status covers it. |
| `/links` | provenance log | Port as a `/provenance` command over the same JSONL design (still useful, pure file IO). |
| `/today-usage` | aggregate usage | Port using DSH's session event model (`session/event`), or defer (DSH has its own telemetry). |
| `/sub-models` | per-agent model config editing | Port as `/role-models` backed by a settings document (`ctx.settings` / `settings.yaml`), using DSH settings UI rather than a custom TUI selector. |
| `/notify` | Windows toast toggle | Port `/notify` + `sendWindowsToast` (pure PowerShell — directly reusable). |
| `/launch` | `/launch` orchestration | Port as `/launch` command (see above). |
| `agents/*.md` (6 roles) | role system prompts (frontmatter: name/description/tools) | Keep as Markdown; re-root under DSH as **agent presets** (`dsh-agent-presets`) or as a skill the model is told to apply. Frontmatter `tools:` is the only pi-ism to drop. |
| `skills/workflow-orchestrator/SKILL.md` | PM orchestration skill | Port almost verbatim (adapt tool names: `subagent`→`role_subagent`, `create_goal`→`goal`/RA-GOAL, `wiki-nav`→native wiki, `recentwork`/`Wiki` stay repo-level). |
| `tab-runs.ts` / `tab-runs-runtime.ts` | tab ledger, `tab-finish`, `reclaim-tabs`, `tab-status` | Mostly obsolete on DSH. `dsh-tool-subagent-report` + `send_message` + session events replace `tab-finish`/`event-bus`. Keep only if we still open separate sessions. |
| `timers.ts` / `timers-runtime.ts` | auto-nudge timers | Adopt `cordis-plugin-timer` / `dsh-schedule`; port only the "nudge a session with a canned message" policy if needed. |
| `event-bus.ts` / `report.ts` | fs.watch completion → inject message | Obsolete: DSH agent loop + jobs notices are the event bus. |
| `async-panel.ts` | custom subagent TUI panel | Obsolete: DSH web has `dsh-client-ui-jobs` / `dsh-client-ui-subagent`. Optional client-plugin if we want a custom panel. |
| `links.ts` | provenance JSONL | Port as-is (pure). |
| `identity.ts` | tab/subagent/main session flags | Most of it is pi-specific (`PI_TAB_RUN_ID`). DSH identifies owners via `Agent`/`SessionId`; fold into the bundle instead. |
| `external-cli.ts` | `cli:claude/codex/agy/atomcode` backends | Optional. DSH's `dsh-llm-*` providers are the idiomatic model backends; keep only if the user genuinely needs to shell out to those CLIs. |
| `codex-headers.ts` | per-provider request headers | Optional DSH `llm` provider-config equivalent, or drop. |
| `launch.ts` | build `wt.exe` args + tab title + workflow prompt | Rework: instead of `wt.exe new-tab`, produce a **new-session prompt** or a batch of `subagent` calls. Keep the prompt/normalization logic. |
| `wiki-nav.ts` / `wiki-semantic.ts` | project `Wiki/` navigation | Reusable as a standalone DSH tool plugin (project-level, no pi deps) — port it. (Or rely on `dsh-tool-fs-search`.) |
| `notify-windows.ts` | Windows toast | **Directly reusable** (pure PowerShell). |
| `config.json`/`config.example.json` | per-role models/fallback/thinking | Re-author as a DSH settings document (schema, hot-reloaded). |

---

## 4. The distinctive core worth porting

These are the pieces pi-subagents-win adds *on top of* a harness, that DSH does not ship verbatim:

1. **Role-agent model policy.** Per-role default model, `fallbackModels` chain, per-role
   thinking/reasoning, and short model-alias expansion. This is the "double-click a role" UX the
   plugin is famous for.
2. **Retryable-failure classification + fallback walk.** `classifyModelFailure` (USAGE_CAP /
   RATE_LIMIT / AUTH / TIMEOUT / PROVIDER / OTHER) and the `[subagent-failure kind=…]` block that
   tells the main agent to *switch model* rather than retry. Pure, portable logic.
3. **The role set** (searcher/planner/implementer/code-reviewer/plan-reviewer/consultant) as
   reusable system prompts + the **workflow-orchestrator** skill that says "you are a project
   manager; delegate, don't do it yourself".
4. **Provenance** (`links.jsonl`, "/who spawned what") and **/today-usage** accounting.
5. **Windows notifications** for subagent/parallel/job lifecycle.

---

## 5. Suggested port shape (what this repo scaffolds)

A DSH bundle package named e.g. `@local/dsh-tab-orchestrator`, structured to match every installed
DSH plugin:

```
packages/dsh-tab-orchestrator/
  package.json            # name, exports (./src entry), dsh.bundle.patch → cordis.patch.yml,
                          # peerDeps on @deepseek-ai/cordis + dsh-tools + dsh-commands + dsh-subagent
  cordis.patch.yml        # inserts rows: id dsub-role-models, dsub-role-subagent, dsub-commands, dsub-notify
  src/
    index.ts              # module API: export { name, inject, Config, apply }
    config.ts             # Config = z.object({...})  ← per-role models/fallback/thinking/notifications
    roles.ts              # load agents/*.md frontmatter+body
    classify.ts           # port classifyModelFailure (pure)
    fallback.ts           # resolve/execute a role dispatch, with fallback walk (programmatic + via ctx.subagents)
    dispatch.ts           # the "role_subagent" tool registration (defineTool)
    commands.ts           # /role-agents, /role-models, /links, /today-usage, /notify
    provenance.ts         # port links.ts
    usage.ts              # port today-usage aggregation over DSH session events
    notify.ts             # port notify-windows.ts (pure PowerShell)
  skills/
    workflow-orchestrator/SKILL.md    # DSH-adapted copy
  agents/*.md                         # the 6 role prompts (DSH-adapted)
  README.md                           # install via `dsh plugin --profile web add .`
```

`cordis.patch.yml` is the key: because the package declares `dsh.bundle.patch`, running
`dsh plugin --profile web add <dir>` appends it to `dsh.profile.bundles` automatically (verified in
`dsh/lib/plugin-*.js`: `reconcilePlugins` adds any dependency whose manifest declares `dsh.bundle`).

---

## 6. Verified DSH API reference (for implementers)

These are extracted verbatim from the installed packages; trust them over memory.

### 6.1 Cordis plugin shape (every plugin is `{ name, inject, Config, apply }`)

```ts
import z from '@deepseek-ai/schemastery';

const name = 'my-plugin';
const inject = ['tools', 'commands'];      // services this plugin needs (from `ctx.<key>`)
const Config = z.object({ /* ... */ });

function apply(ctx: Context, config: z.infer<typeof Config>) {
  // register tools/commands/skills here; return nothing (or a disposer)
}

export { Config, apply, inject, name };
```

Mount in `cordis.patch.yml`:
```yaml
- insert:
    - id: my-plugin
      name: '@local/my-plugin'
      config: { ... }
```

### 6.2 Tool registration (`@deepseek-ai/dsh-tools`)

```ts
import { defineTool } from '@deepseek-ai/dsh-tools';
ctx.tools.register(defineTool({
  name: 'role_subagent',
  description: '…',                        // model-facing prompt text (IMPORTANT: write carefully)
  parameters: {                            // plain JSON-Schema object
    agent: { type: 'string', required: true, description: '…' },
    task: { type: 'string', required: true, description: '…' },
    model: { type: 'string' },
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: { /* canonical JSON value */ } },
    render: (_args, value) => [{ type: 'text', text: /* string */ }],
  },
  async execute(args, exec) {
    // args are frozen model args; exec.signal is your AbortSignal;
    // capture outer services via apply()'s closure `ctx`.
    return value;                          // matches output.schema
  },
  presentCall: (args) => ({ card: 'generic', title: '…', kind: 'other', rawInput: args }),
}));
```
- Errors: **throw** inside `execute` → becomes an errored tool result (do not return `{isError}`).
- `exec` (ToolRunContext) has `.signal`, `.agent`, `.name`, `.arguments`, `.callId`,
  `.deferContext(msg)`, `.concludeTurn()`. Live progress to the UI is handled by the harness; a
  long tool should observe `exec.signal`.
- `timeoutMs` on the definition is advisory (enforced by `dsh-tool-call-timeout-policy`).

### 6.3 Command registration (`@deepseek-ai/dsh-commands`)

```ts
ctx.commands.register({
  name: 'role-agents',                 // lowercase, no slash
  description: '…',
  input: { hint: '[<agent>]' },
  handler: async (invocation) => {     // { agent, rawInput, signal }
    return { kind: 'success', text: '…' }    // or { kind: 'error', text: '…' }
  },
});
```
Auto-listed in the web slash menu and `command/run`+`command/done` are appended to the session log.

### 6.4 Per-role model via native subagent

`dsh-tool-subagent` `Config.agentOptions.model` pins the model for that tool instance. So one clean
strategy is **one subagent-tool row per role** (e.g. `tool-subagent-searcher`, `-planner`, …) with
`agentOptions.model` set from the role config — the model-facing name changes per role. The general
`subagent` tool already gives sync/async/parallel semantics, so the only custom code left is the
`Config` (models/fallback), a **fallback policy** that wraps retryable failures by resubmitting to
another role's tool, and the `[subagent-failure]` guidance.

### 6.5 Per-agent config

DSH stores runtime settings in `$DSH_HOME/settings.yaml` (confirmed: `agent-default-model`,
`llm-pi-ai.providers` live there). A port of `/sub-models` should read/write a `subagents-win:`
section via `ctx.settings` or the settings-file backend, sharing the same web Models settings.

---

## 7. Build / install / verify

```bash
# 1. from G:\code\dsh-tabs
cd packages/dsh-tab-orchestrator
pnpm install                       # ensure @deepseek-ai/cordis etc. resolve to installed versions
pnpm build                         # tsc → lib/index.js (+ types)  [or rely on DSH source-execution]
# 2. mount into the running web profile
dsh plugin --profile web add ..\..\packages\dsh-tab-orchestrator
# 3. restart / reload the dsh web profile, then check the slash menu (~/.dsh/profiles/web)
#    and that the new tools appear in the session's tool catalog.
```

Because the package declares `dsh.bundle.patch`, `dsh plugin` auto-appends it to
`dsh.profile.bundles`. Tool/command availability is service-availability driven (see
`dsh-base/cordis.patch.yml`), so with `tools`, `commands`, `subagent`, `jobs`, `skills` all mounted
in base, the bundle's rows just need `inject` to include them.

---

## 8. Scope / phasing

1. **Phase A (this scaffold):** bundle + `role_subagent` tool + `/role-agents` `/role-models` +
   provenance (`/links`) + `/today-usage` + `/notify` + `classify`/fallback + role prompts +
   `workflow-orchestrator` skill. Pure, buildable, testable in isolation.
2. **Phase B:** `wiki-nav`/`wiki-semantic` as a standalone tool plugin (reusable on any repo).
3. **Phase C (optional):** `external-cli.ts` backends and a small client plugin for a custom
   "async task list" panel.

---

## 9. Risks / decisions to confirm

- **"Tabs" semantics change.** pi's visible Windows Terminal tab ↔ DSH's single web session. Decide
  whether `/launch` should (a) fan out to parallel `subagent` calls in the current session, or
  (b) open a brand-new DSH session per task. Default recommendation: (a) with the workflow skill.
- **Which fallback style.** Prefer DSH-native retry (`dsh-llm-retry`) for transport retries, and port
  only the *model-switch guidance* (USAGE_CAP), which DSH does not surface as crisply.
- **Wiki.** `wiki-nav` is portable and valuable; confirm whether to ship it in the same bundle or a
  separate `@local/dsh-wiki-nav` package so it can be shared by unrelated workflows.
