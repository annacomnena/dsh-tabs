/**
 * `cli:*` subagent backends — shell out a locally-installed CLI whose account/credit
 * is independent of the API providers. Ported (compact) from pi's `external-cli.ts`.
 *
 * Use case: the main session runs on API credit (DSH llm providers); when API credit
 * is tight / package-capped (USAGE_CAP), a role's subagent can instead run inside a
 * local CLI that carries its OWN account credit (`agy`, `atomcode`, and if installed
 * `claude` / `codex`). This bills that CLI's pool without touching the main credit.
 *
 * Policy: never pick a model for an external CLI (`cli:<backend>/model` is rejected);
 * each CLI uses its own account-default model. Only used when a role/tab's configured
 * default/fallback is a `cli:` ref.
 */

import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * Backend registry. To add a new external CLI, append one record here (name,
 * command candidates, args builder, optional stdin mode). Everything else
 * (parse/validate/spawn/env/stall/kill) is generic over the registry, so no
 * other switch needs touching.
 */
export interface ExternalBackendDef {
  /** Canonical backend id (also the `cli:` suffix). */
  readonly id: string;
  /** Which commands to probe on PATH (name variants per OS). */
  readonly commandCandidates: (os: "win32" | "other") => string[];
  /** Build argv for the spawned CLI. May capture default-model behavior only. */
  readonly buildArgs: (opts: { prompt: string; thinking?: string; timeoutMs?: number }) => string[];
}

export const EXTERNAL_BACKENDS: Record<string, ExternalBackendDef> = {
  claude: {
    id: "claude",
    commandCandidates: (os) => (os === "win32" ? ["claude.exe", "claude"] : ["claude"]),
    buildArgs: ({ prompt }) => ["--dangerously-skip-permissions", "-p", prompt],
  },
  codex: {
    id: "codex",
    commandCandidates: (os) => (os === "win32" ? ["codex.cmd", "codex.exe", "codex"] : ["codex"]),
    buildArgs: ({ prompt }) => ["exec", "--json", prompt],
  },
  agy: {
    id: "agy",
    commandCandidates: (os) => (os === "win32" ? ["agy.cmd", "agy.exe", "agy"] : ["agy"]),
    buildArgs: ({ prompt, thinking, timeoutMs }) => {
      const args = ["--dangerously-skip-permissions"];
      if (thinking) args.push("--effort", thinking);
      const minutes = timeoutMs && timeoutMs > 0 ? Math.max(Math.ceil(timeoutMs / 60_000), 30) : 30;
      args.push("--print-timeout", `${minutes}m0s`, "-p", prompt);
      return args;
    },
  },
  atomcode: {
    id: "atomcode",
    commandCandidates: (os) => (os === "win32" ? ["atomcode.cmd", "atomcode.exe", "atomcode"] : ["atomcode"]),
    buildArgs: ({ prompt }) => ["-y", "-p", prompt],
  },
  // To extend: add `myname: { id, commandCandidates, buildArgs }` here.
};

export const EXTERNAL_BACKEND_IDS = Object.keys(EXTERNAL_BACKENDS);
export const EXTERNAL_CLI_PREFIX = "cli:";

export interface ExternalSubagentResult {
  status: "completed" | "failed";
  output: string;
  error?: string;
}

export type ExternalBackend = keyof typeof EXTERNAL_BACKENDS & string;

export function isExternalCliModel(ref?: string | null): boolean {
  if (!ref) return false;
  return ref.trim().toLowerCase().startsWith(EXTERNAL_CLI_PREFIX);
}

/** Parse cli:<backend>; rejects cli:<backend>/<model>. Returns canonical ref or null. */
export function parseExternalCliModel(ref: string): { backend: ExternalBackend; canonical: string } | null {
  const raw = ref.trim();
  if (!raw.toLowerCase().startsWith(EXTERNAL_CLI_PREFIX)) return null;
  const rest = raw.slice(EXTERNAL_CLI_PREFIX.length).trim();
  if (!rest || rest.includes("/")) return null;
  const backend = rest.toLowerCase();
  if (!EXTERNAL_BACKENDS[backend]) return null;
  return { backend: backend as ExternalBackend, canonical: `${EXTERNAL_CLI_PREFIX}${backend}` };
}

export function normalizeExternalCliModel(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const parsed = parseExternalCliModel(String(raw).trim());
  if (!parsed) throw new Error(`Unknown external CLI model "${raw}". Use cli:${EXTERNAL_BACKEND_IDS.join(", cli:")} (each uses its own default model).`);
  return parsed.canonical;
}

function resolveCommand(backend: ExternalBackend): string {
  const def = EXTERNAL_BACKENDS[backend];
  const os = process.platform === "win32" ? "win32" : "other";
  for (const name of def?.commandCandidates(os) ?? [backend]) {
    try {
      const found = execFileSync(process.platform === "win32" ? "where" : "which", [name], { encoding: "utf8", shell: process.platform === "win32" })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s && existsSync(s));
      if (found) return found;
    } catch {
      /* next */
    }
  }
  return backend; // let spawn surface a clear error
}

export function runExternalCli(params: {
  modelRef: string;
  task: string;
  systemPrompt?: string;
  thinking?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  cwd?: string;
}): Promise<ExternalSubagentResult> {
  const parsed = parseExternalCliModel(params.modelRef);
  if (!parsed) return Promise.resolve({ status: "failed", output: "", error: `invalid cli ref: ${params.modelRef}` });
  const { backend } = parsed;
  const prompt = [params.systemPrompt?.trim(), params.task.trim()].filter(Boolean).join("\n\n");

  return new Promise((resolve) => {
    const command = resolveCommand(backend);
    const def = EXTERNAL_BACKENDS[backend];
    const args = def.buildArgs({ prompt, thinking: params.thinking, timeoutMs: params.timeoutMs });
    const child = spawn(command, args, {
      cwd: params.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32" && command.toLowerCase().endsWith(".cmd"),
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let forceKill: ReturnType<typeof setTimeout> | null = null;
    const kill = () => {
      child.kill("SIGTERM");
      forceKill = setTimeout(() => child.kill("SIGKILL"), 3000);
    };
    if (params.signal?.aborted) kill();
    else params.signal?.addEventListener("abort", kill, { once: true });

    // Stall (inactivity) timeout: any output resets it.
    let stall: ReturnType<typeof setTimeout> | null = null;
    const reset = () => {
      if (stall) clearTimeout(stall);
      if (!params.timeoutMs) return;
      stall = setTimeout(() => {
        timedOut = true;
        kill();
      }, params.timeoutMs);
    };
    reset();

    child.stdout.on("data", (c: Buffer) => {
      reset();
      if (stdout.length < 5_000_000) stdout += c.toString("utf8");
    });
    child.stderr.on("data", (c: Buffer) => {
      reset();
      if (stderr.length < 128 * 1024) stderr += c.toString("utf8");
    });
    child.on("error", (err) => {
      if (stall) clearTimeout(stall);
      resolve({ status: "failed", output: stdout.trim(), error: err.message });
    });
    child.on("close", (code) => {
      if (stall) clearTimeout(stall);
      if (forceKill) clearTimeout(forceKill);
      if (timedOut) return resolve({ status: "failed", output: stdout.trim(), error: "timeout" });
      if (code !== 0) return resolve({ status: "failed", output: stdout.trim(), error: stderr.trim() || `exit ${code}` });
      resolve({ status: "completed", output: stdout.trim() });
    });
  });
}

// (args building now lives in each backend's registry `buildArgs` entry above.)
