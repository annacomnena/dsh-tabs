/**
 * CodeGraph guidance — pi-codegraph's `before_agent_start` system-prompt injection,
 * re-homed on DSH as a loadable skill (mirrors the `discipline.ts` skill pattern).
 *
 * pi stamped a block telling the agent to prefer CodeGraph structural tools over
 * grep/read. On DSH the equivalent is a skill the orchestrating session can load so
 * the model knows when to reach for the `codegraph_*` tools from this package.
 */

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-skill";
import type { LiveSettings } from "./settings.js";

export function buildCodeGraphGuidance(): string {
  return `# CodeGraph 使用指引（结构化的代码库导航）

CodeGraph tools 以 codegraph_* 形式可用。

## 什么时候用
- 架构、流程、某符号在哪、改动影响面、代码库导航类问题：**在 grep/read 之前** 直接用 CodeGraph 工具。
- \`codegraph_explore\` 优先用于宽泛的 "怎么工作的""X 如何到达 Y" 类问题。
- \`codegraph_search\` 用于按符号名查找声明；也用于 symbols（不是任意文本或常量值）。
- \`codegraph_files\` 用于项目文件结构。
- \`codegraph_node\` 用于已知符号名时的单符号细节 + callers/callees 路径。
- \`codegraph_callers\` / \`codegraph_impact\` 用于影响/流程分析。

## 回退规则
- 若 codegraph_search 无精确命中，先试 codegraph_explore 或 codegraph_files/codegraph_node，
  再回退到 grep/read。CodeGraph 的符号搜索可能错过字面常量或生成名（它们仍存在于源码文本中）。
- 仅当 CodeGraph 不够，或用户要求纯文本字面匹配时，才用 grep/read。

## 前置条件（若工具返回未启用/未初始化错误）
- 开启设置 \`tab-orchestrator.codegraphEnabled\`（默认关闭）。
- 目标项目已初始化：\`cd <proj> && codegraph init\`。
- 全局安装 CLI：\`npm i -g @colbymchenry/codegraph\`。
`;
}

/** Register the CodeGraph guidance as a runtime skill the orchestrating session can load. */
export function registerCodeGraphSkill(ctx: Context, live: LiveSettings): (() => void) | undefined {
  if (!live.codegraphEnabled()) return undefined;
  try {
    return ctx.skills.register({
      name: "codegraph-guidance",
      source: "runtime",
      description:
        "CodeGraph 使用指引：何时用 codegraph_* 结构化工具有、各工具用途、何时回退到 grep/read、前置条件。",
      content: buildCodeGraphGuidance(),
      invocation: { modelInvocable: true, userInvocable: true },
    });
  } catch (err) {
    console.error("[tab-orchestrator] failed to register codegraph skill:", err);
    return undefined;
  }
}
