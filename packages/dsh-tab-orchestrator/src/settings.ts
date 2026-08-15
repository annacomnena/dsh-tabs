/**
 * Live plugin settings — a `tab-orchestrator` settings namespace surfaced in the DSH
 * web Settings UI (via `ctx.settings.register`), so the user can:
 *   - pick each role's default subagent model (per-role, editable),
 *   - toggle whether the Wiki/document system is enabled (`wikiEnabled`),
 *     which is OFF by default and only used when the user has sufficient credit
 *     for the search/Wiki-verification models.
 *
 * Values are read LIVE at dispatch time (not frozen from cordis config), so edits
 * take effect without a reload. If no settings service is mounted, we fall back to
 * the cordis-composed entry config (same as before).
 */

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-settings";
import z from "@deepseek-ai/schemastery";
import { settingsNamespace, type SettingsScope } from "@deepseek-ai/dsh-settings";
import { RoleModelConfig, type ConfigValue } from "./config.js";

/** Default per-role model refs (empty string = harness default). */
export const DEFAULT_MODELS: Record<string, string> = {
  searcher: "",
  planner: "",
  "plan-reviewer": "",
  implementer: "",
  "code-reviewer": "",
  consultant: "",
};

const NAMESPACE = settingsNamespace("tab-orchestrator");

/** Namespace schema (surfaces in the web Settings UI). Defaults live in the
 * `base` layer (see registerSettings), not as schema `.default()` — schemastery
 * settings writes with inline `.default` on dict/boolean fields can be rejected
 * by host-side rehydration/validation, which would make the UI write fail.
 */
export const SettingsSchema = z.object({
  models: z.dict(z.string()),
  fallbackModels: z.dict(z.array(z.string().required())),
  labels: z.dict(z.string()),
  notifications: z.boolean(),
  wikiEnabled: z.boolean(),
  codegraphEnabled: z.boolean(),
});

export type SettingsValue = {
  models?: Record<string, string>;
  fallbackModels?: Record<string, string[]>;
  labels?: Record<string, string>;
  notifications?: boolean;
  wikiEnabled?: boolean;
  codegraphEnabled?: boolean;
};

/** A live resolver: reads current settings on every call. */
export interface LiveSettings {
  readonly scope: SettingsScope<SettingsValue> | undefined;
  /** Current role model config (for models/fallback/labels). */
  roleConfig(): RoleModelConfig;
  /** Current wiki-enabled toggle. */
  wikiEnabled(): boolean;
  /** Current codegraph-enabled toggle. */
  codegraphEnabled(): boolean;
  /** Whether notifications are on. */
  notifications(): boolean;
  /** Persist a patch (e.g. from /role-models). */
  update(patch: SettingsValue): Promise<void>;
  /** Available model refs (provider/model) from the configured llm providers + cli backends. */
  modelCatalog(): string[];
}

/**
 * Register the settings namespace with `ctx.settings`, using the cordis entry
 * config as the `base` layer. Falls back to the entry config if no settings
 * service is mounted. Returns a live resolver + a disposer.
 */
export function registerSettings(
  ctx: Context,
  entry: ConfigValue,
): { live: LiveSettings; disposer: () => void } {
  // Base layer = the cordis-composed config (schema defaults < base < user).
  const base: SettingsValue = {
    models: { ...DEFAULT_MODELS, ...(entry.models ?? {}) },
    fallbackModels: entry.fallbackModels ?? {},
    labels: entry.labels ?? {},
    notifications: entry.notifications !== false,
    wikiEnabled: entry.wikiEnabled ?? false,
    codegraphEnabled: entry.codegraphEnabled ?? false,
  };

  let scope: SettingsScope<SettingsValue> | undefined;
  let disposer = () => void 0;
  try {
    scope = ctx.settings.register<SettingsValue>(NAMESPACE, SettingsSchema, { base: base as never });
    disposer = () => {
      try {
        // SettingsScope has no explicit dispose in the public face; disposal rides
        // the registering fiber. We keep a no-op here.
      } catch {
        /* ignore */
      }
    };
  } catch (err) {
    // Surface registration failures instead of silently disabling writes — a
    // failed register would otherwise make `live.update` / the client scope a
    // no-op (reads work via the base layer, writes never land in settings.yaml).
    console.error("[tab-orchestrator] ctx.settings.register failed:", err instanceof Error ? err.message : err);
    scope = undefined; // settings service not mounted → fall back to base entry
  }

  const readValue = (): SettingsValue => {
    if (scope) {
      try {
        return scope.get();
      } catch {
        /* fall through */
      }
    }
    return base;
  };

  const live: LiveSettings = {
    scope,
    roleConfig: () => {
      const v = readValue();
      return new RoleModelConfig(
        v.models ?? {},
        v.fallbackModels ?? {},
        v.labels ?? {},
        v.notifications !== false,
      );
    },
    wikiEnabled: () => {
      const v = readValue();
      return v.wikiEnabled === true;
    },
    codegraphEnabled: () => {
      const v = readValue();
      return v.codegraphEnabled === true;
    },
    notifications: () => {
      const v = readValue();
      return v.notifications !== false;
    },
    modelCatalog: () => {
      const out = new Set<string>();
      try {
        const doc = (ctx.settings as unknown as { get?(ns: string): unknown }).get?.("llm-pi-ai");
        const providers = (doc as { providers?: Record<string, { models?: Array<{ id?: string }> }> } | undefined)?.providers;
        for (const [provider, def] of Object.entries(providers ?? {})) {
          for (const m of def?.models ?? []) {
            if (m?.id) out.add(`${provider}/${m.id}`);
          }
        }
      } catch {
        /* ignore unreadable catalog */
      }
      // Independent-credit local CLI backends (never pick a model for them).
      for (const b of ["claude", "codex", "agy", "atomcode"]) out.add(`cli:${b}`);
      return [...out].sort();
    },
    async update(patch: SettingsValue) {
      if (scope) await scope.update(patch);
    },
  };

  return { live, disposer };
}
