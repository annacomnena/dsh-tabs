/**
 * Retryable-failure classification, ported verbatim from pi-subagents-win
 * `extensions/index.ts#classifyModelFailure`. Pure; no harness dependency.
 *
 * Classifies provider/model-layer failures so the orchestrating agent can act:
 * walk the fallback chain, or switch the main-session model when a package/usage
 * cap is hit (USAGE_CAP). Zhipu/GLM package exhaustion commonly surfaces as a bare
 * HTTP 429 (not a Chinese "套餐" string) — those are treated as USAGE_CAP, not a
 * soft rate limit.
 */

export type FailureKind =
  | "usage_cap"
  | "rate_limit"
  | "auth"
  | "provider"
  | "timeout"
  | "stall"
  | "other";

export interface FailureClass {
  retryable: boolean;
  kind: FailureKind;
  label: string;
}

/** Short, safe lowercase normalization (cheap; avoids the cost of a toLowerCase on the whole msg). */
function lower(s: string): string {
  return s.toLowerCase();
}

export function classifyModelFailure(
  error: string,
  modelHint?: string,
): FailureClass {
  const message = lower(error);
  const model = lower(modelHint ?? "");

  const isZhipuFamily =
    /(^|[\/\s_-])(zhipu|glm|智谱)/i.test(model) ||
    /(zhipu|glm|智谱|bigmodel)/i.test(message);

  const usageWording =
    /(用量|额度|套餐|资源包|余量|余额不足|欠费|over.?quota|quota.?exceed|exceeded.{0,40}quota|usage.?limit|limit.?exceed|token.?limit|out of credit|insufficient.?credit|insufficient.?balance|billing|package.?limit|plan.?limit|subscription.?limit|free.?tier|capacity.?exceed|resource.?exhausted|tokens?.{0,20}(用尽|耗尽|上限)|已达上限|到达上限|超出限额|\b1302\b|\b1113\b)/i.test(
      error,
    ) || /\b(quota|credit)\b/i.test(message);

  const is429 =
    /\b429\b|too many requests|rate.?limit|throttl/i.test(message);

  // Zhipu: exhausted package almost always returns 429 → USAGE_CAP (switch model).
  if (usageWording || (is429 && isZhipuFamily)) {
    return { retryable: true, kind: "usage_cap", label: "USAGE_CAP" };
  }

  // Non-Zhipu bare 429 without quota wording: often still a hard cap on free
  // tiers; prefer USAGE_CAP guidance so the main agent switches model rather
  // than busy-waiting.
  if (is429) {
    if (
      /(retry.?after|overloaded|temporarily|try again later)/i.test(message) &&
      !usageWording
    ) {
      return { retryable: true, kind: "rate_limit", label: "RATE_LIMIT" };
    }
    return { retryable: true, kind: "usage_cap", label: "USAGE_CAP" };
  }

  if (/(api key|authentication|unauthorized|forbidden|\b401\b|\b403\b)/i.test(message)) {
    return { retryable: true, kind: "auth", label: "AUTH" };
  }

  // A "stall" is not a model/provider error — a stuck task won't fix itself by
  // switching models, so it does not burn a fallback attempt.
  if (/(stall|no output for|stall-timeout|\bstalled\b)/i.test(message)) {
    return { retryable: false, kind: "stall", label: "STALL" };
  }

  if (/(timeout|\b408\b|timed?\s*out)/i.test(message)) {
    return { retryable: true, kind: "timeout", label: "TIMEOUT" };
  }

  const providerish =
    /(model.{0,80}(not found|unavailable|may not exist|not exist|no access)|issue with the selected model|provider|\b404\b|econnreset|enotfound|fetch failed|network|service unavailable|cli not found on path|exited with code|agent execution terminated|claude failed|claude error|codex failed|codex error|agy|atomcode|location is not supported)/i.test(
      message,
    );
  if (providerish) {
    return { retryable: true, kind: "provider", label: "PROVIDER" };
  }

  return { retryable: false, kind: "other", label: "OTHER" };
}

/** True when a failed result should trigger a fallback attempt. */
export function isRetryableModelFailure(error: string | undefined, model?: string): boolean {
  if (!error) return false;
  return classifyModelFailure(error, model).retryable;
}

/**
 * Build the main-agent-facing guidance block: original error + what was tried +
 * an explicit instruction to switch the session model when usage is capped.
 */
export function formatFailureForMainAgent(
  error: string,
  failedModel: string,
  triedModels: string[] | undefined,
): string {
  const cls = classifyModelFailure(error, failedModel);
  const tried =
    triedModels && triedModels.length > 0 ? triedModels : [failedModel].filter(Boolean);
  const lines: string[] = [
    `[subagent-failure kind=${cls.label} retryable=${cls.retryable}]`,
    `failed_model=${failedModel}`,
    `tried_models=${tried.join(" → ")}`,
    `error=${error}`,
  ];
  if (cls.kind === "usage_cap") {
    lines.push(
      "",
      "ACTION_REQUIRED (orchestrating agent):",
      "- This is a package/usage cap (many providers return a bare HTTP 429 when quota is exhausted).",
      "- Do NOT retry the same model (waiting will not restore quota).",
      "- Switch the session to a higher-tier / different-provider model, then retry.",
      "- Avoid the tried_models list above.",
    );
  } else if (cls.retryable) {
    lines.push(
      "",
      "ACTION_REQUIRED (orchestrating agent):",
      "- Provider/model-layer failure; switch model or retry the failing step.",
    );
  }
  return lines.join("\n");
}
